import './PostTerms.css';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { Collection, EntryDoc } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { assignedTermIds, entriesWithTerm, hasArchivePages, isArchiveGrouping, termIdFor, termNameKey } from '@shared/collections';
import { archiveRoute, defaultArchiveDescription } from '@shared/archives';
import { TEXT_LIMITS } from '@shared/text-limits';
import { syncedTermHolds, termFeedUses } from '@engine/terms';
import { commitOps, confirmDialog, getState, shownAt, toast, undoAction, useStore } from '../store';
import { Tooltip, untruncated } from '../components/Tooltip';
import { DisclosureMark, DraftInput, Modal, Tabs } from '../components/ui';
import { contentMode } from '../lib/content-mode';
import { isImeComposing } from '../lib/ime';
import { trackApply } from '../lib/pending';
import { postAt, type PostRef } from '../lib/posts';
import { entriesCount, entryNounLower, inSentence, pluralNoun, termNoun, termsEmptyNote } from '@shared/content';

/**
 * The groupings a post is filed under: those its collection declares (the blog starts with categories and tags). One
 * removed in the collection's settings is gone from here too (#675), so filing a post never brings it back.
 */
export function postTaxonomies(collection: Collection): Array<{ id: string; label: string }> {
  const own = collection.settings.taxonomies && typeof collection.settings.taxonomies === 'object' ? collection.settings.taxonomies : {};
  return Object.entries(own).map(([id, t]) => ({ id, label: typeof t?.label === 'string' ? t.label : id }));
}

/** What the terms manager is called: "Categories and tags" for articles, the groupings' own names for records. */
export function termsManagerTitle(collection: Collection): string {
  const groupings = postTaxonomies(collection);
  const named = groupings.map((g) => g.label);
  if (groupings.length === 2 && groupings[0].id === 'categories' && groupings[1].id === 'tags') return 'Categories and tags';
  return named.length === 1 ? named[0] : named.length ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)!.toLowerCase()}` : 'Groupings';
}

/** A grouping's terms in the order they are offered. */
export function termsOf(collection: Collection | undefined, taxonomyId: string): Array<{ id: string; label: string }> {
  const t =
    collection?.settings.taxonomies && Object.hasOwn(collection.settings.taxonomies, taxonomyId)
      ? collection.settings.taxonomies[taxonomyId]
      : undefined;
  const terms = t?.terms && typeof t.terms === 'object' ? t.terms : {};
  return Object.entries(terms).map(([id, x]) => ({ id, label: typeof x?.label === 'string' ? x.label : id }));
}

/** The term of a grouping with this name, ignoring case. */
const termCalled = (collection: Collection | undefined, taxonomyId: string, label: string) =>
  termsOf(collection, taxonomyId).find((t) => termNameKey(t.label) === termNameKey(label));

/**
 * The answer to a change sent at a revision: applied (with the revision it made), the project moved on
 * (`STALE_REVISION`, at the revision the project has reached), or refused, with why when it is known (`message`).
 */
type Sent = { ok: boolean; revision: number; error?: { code: string; message?: string } } | null;

/**
 * How long after it is asked for a change keeps being worked out again while other saves move the project on, before
 * it is refused. From the click, not from its turn, so changes asked for together are all answered within it, well
 * before leaving the project gives up waiting on them.
 */
const STALE_FOR_MS = 6_000;
/** Said beside a change the project kept moving on from for all that time. */
const KEPT_CHANGING = 'The project kept changing while it was saving.';
/** Said beside a change whose project, changed meanwhile, never reached the editor to work it out again from. */
const NOT_SHOWN = 'The latest changes to the project didn’t reach the editor in time.';
/** Why a change was not saved, beside it: the project's own words when it said why. */
export const refusalReason = (r: Sent | undefined): string | undefined => (r && !r.ok ? r.error?.message : undefined);
const refusedFor = (message: string, revision = getState().snapshot?.revision ?? 0): Sent => ({
  ok: false,
  revision,
  error: { code: 'REFUSED', message }
});

/**
 * The categories and tags of the post open in the writer: what it is filed under as removable chips, and a chooser,
 * opened on demand, whose field finds a term or adds a new one (filing the post under it in one step) above the terms
 * to tick. Each change is worked out from the project as it is when its turn comes,
 * after the one before it has landed, and sent checked against that revision, so it never writes over another change
 * to the post; Publish and Save draft wait for every change asked for, from the moment it is asked.
 */
export function PostTermFields({
  post,
  collection,
  entry,
  sendAt,
  track,
  refused,
  canAddTerms = true
}: {
  post: PostRef;
  collection: Collection;
  entry: EntryDoc;
  sendAt: (ops: EditOperation[], label: string, revision: number) => Promise<Sent>;
  track: <T>(p: Promise<T>) => Promise<T>;
  refused: () => void;
  /** Whether a new term can be added from here: a live session's guest files entries only under those there are (#2187). */
  canAddTerms?: boolean;
}) {
  const revision = useStore((s) => s.snapshot?.revision ?? 0);
  const protectedDesign = useStore((s) => contentMode(s.snapshot));
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  /**
   * What this writer last filed the post under in each grouping, and the revision that change made: the next change
   * is worked out from it while the project's copy with it is still on its way.
   */
  const sent = useRef<Record<string, { ids: string[]; revision: number; opening: string }>>({});
  /**
   * Send the change `make` works out from the post's terms of a grouping as the project has them, again if the project
   * moved on meanwhile. Undefined when there was nothing to change; not ok, with why, when it was refused.
   */
  const change = (
    taxonomyId: string,
    make: (c: Collection, ids: string[]) => { ops: EditOperation[]; label: string } | null
  ): Promise<Sent | undefined> => {
    // The project it was asked for in, and when: a change waiting its turn while another project opens is never sent
    // to that one.
    const until = performance.now() + STALE_FOR_MS;
    const opening = getState().snapshot?.workspaceKey;
    const attempt = async (): Promise<Sent | undefined> => {
      /** Whether the project's copy came after the last answer that it had moved on. */
      let shown = true;
      for (let tries = 0; ; tries++) {
        const now = getState().snapshot;
        // The project closed (or another opened) meanwhile: nothing is sent to it.
        if (!now || now.workspaceKey !== opening) return refusedFor('The project was closed before it was saved.');
        const c = now.state.collections[post.collectionId];
        const e = postAt(now.state, post);
        if (!c || !e) return refusedFor(`This ${entryNounLower(collection)} is no longer in the project.`, now.revision);
        const stored: unknown = e.terms && Object.hasOwn(e.terms, taxonomyId) ? e.terms[taxonomyId] : [];
        // The project's copy without this writer's last change yet: worked out from that change, at the revision it made.
        const last = sent.current[taxonomyId];
        const mine = last?.opening === opening ? last : undefined;
        const behind = !!mine && now.revision < mine.revision;
        const ids = behind ? mine.ids : Array.isArray(stored) ? (stored as string[]) : [];
        const planned = make(c, ids);
        if (!planned) return undefined;
        const at = behind ? mine.revision : now.revision;
        const r = await sendAt(planned.ops, planned.label, at);
        if (r?.ok) {
          const update = planned.ops.find((o) => o.type === 'entry.update');
          const next = update?.type === 'entry.update' ? update.terms?.[taxonomyId] : undefined;
          if (next) sent.current[taxonomyId] = { ids: next, revision: r.revision, opening: now.workspaceKey };
        }
        if (!r || r.ok || r.error?.code !== 'STALE_REVISION') return r;
        // The project moved on: other saves of the post (a field saved as the author pauses, a picture stored) landed
        // first. Worked out again once the project's copy with them is here, however long it takes to come, rather
        // than again from the copy it was refused at; a pause too, after the first few, while saves keep landing.
        // At least a revision past the one it was sent at: an answer that names no newer one (a live session's guest
        // whose copy could not be fetched) is never sent again at once.
        const left = until - performance.now();
        shown = left > 0 && (await shownAt(Math.max(r.revision, at + 1), now.workspaceKey, left));
        // The copy not shown in the time left ends the trying, though the timer may come a moment before the clock
        // reaches `until`: never sent again against a copy it never had. (Another project opened: refused above.)
        if (performance.now() >= until || (!shown && getState().snapshot?.workspaceKey === now.workspaceKey)) break;
        if (tries >= 3) await new Promise((done) => setTimeout(done, Math.min(50 * (tries - 2), 250)));
      }
      // Said beside the picker, with a way to try again (TermChecks), rather than in a toast that goes.
      return refusedFor(shown ? KEPT_CHANGING : NOT_SHOWN);
    };
    const run = async (): Promise<Sent | undefined> => {
      try {
        const r = await attempt();
        if (r && !r.ok) refused();
        return r;
      } catch {
        refused();
        return refusedFor('It could not be saved.');
      }
    };
    const p = chain.current.then(run, run);
    chain.current = p.catch(() => undefined);
    // Followed from the moment it is asked for: Publish, Save draft and closing the project wait for it, and closing
    // hears when it was not saved.
    trackApply(
      p.then(
        (r) =>
          r === null || (r && !r.ok)
            ? { ok: false, message: `A category or tag change was not saved.${refusalReason(r) ? ` ${refusalReason(r)}` : ''}` }
            : { ok: true },
        () => ({ ok: false, message: 'A category or tag change was not saved.' })
      )
    );
    return track(p.catch(() => null));
  };
  const toggle = (taxonomyId: string, termId: string, on: boolean, label: string) =>
    change(taxonomyId, (_c, ids) =>
      ids.includes(termId) === on
        ? null
        : {
            ops: [
              {
                type: 'entry.update',
                collectionId: post.collectionId,
                entryId: post.entryId,
                terms: { [taxonomyId]: on ? [...ids, termId] : ids.filter((id) => id !== termId) }
              }
            ],
            label: `${on ? `File ${entryNounLower(collection)} under` : `Take ${entryNounLower(collection)} out of`} “${label}”`
          }
    );
  const add = (taxonomyId: string, label: string) =>
    change(taxonomyId, (c, ids) => {
      const existing = termCalled(c, taxonomyId, label);
      if (existing)
        return ids.includes(existing.id)
          ? null
          : {
              ops: [
                {
                  type: 'entry.update',
                  collectionId: post.collectionId,
                  entryId: post.entryId,
                  terms: { [taxonomyId]: [...ids, existing.id] }
                }
              ],
              label: `File ${entryNounLower(collection)} under “${existing.label}”`
            };
      // The new term's ID is chosen here, as the engine would choose it, so the post is filed under it in the same step.
      const terms =
        (c.settings.taxonomies && Object.hasOwn(c.settings.taxonomies, taxonomyId) ? c.settings.taxonomies[taxonomyId].terms : undefined) ??
        {};
      const termId = termIdFor(terms, label, undefined, assignedTermIds(c, taxonomyId));
      return {
        ops: [
          { type: 'collection.createTerm', collectionId: post.collectionId, taxonomyId, label, termId },
          { type: 'entry.update', collectionId: post.collectionId, entryId: post.entryId, terms: { [taxonomyId]: [...ids, termId] } }
        ],
        label: `Add ${termNoun(taxonomyId)} “${label}”`
      };
    });
  return (
    <>
      {postTaxonomies(collection).map((t) => (
        <TermChecks
          key={t.id}
          taxonomy={t}
          terms={termsOf(collection, t.id)}
          chosen={Array.isArray(entry.terms?.[t.id]) ? entry.terms[t.id] : []}
          revision={revision}
          entry={entryNounLower(collection)}
          onToggle={(id, on, label) => toggle(t.id, id, on, label)}
          protectedDesign={protectedDesign}
          onAdd={canAddTerms && !protectedDesign ? (label) => add(t.id, label) : undefined}
        />
      ))}
    </>
  );
}

/**
 * What one term of a grouping is called in a sentence: "category" and "tag", or the grouping's own name made singular
 * ("Course types" → "course type"), else "category" or "tag" by what it is.
 */
function termSingular(taxonomy: { id: string; label: string }): string {
  const own = inSentence(taxonomy.label.trim());
  if (!own || /^(categories|tags)$/i.test(own)) return termNoun(taxonomy.id);
  if (/[^aeiou]ies$/i.test(own)) return `${own.slice(0, -3)}y`;
  if (/[^s]s$/i.test(own) && !/(ss|us|is)$/i.test(own)) return own.slice(0, -1);
  return termNoun(taxonomy.id);
}

/** Past this many terms the chooser lists the first of them, with the rest a click away (what is typed finds any). */
const MANY_TERMS = 12;

function TermChecks({
  taxonomy,
  terms,
  chosen,
  revision,
  entry,
  onToggle,
  protectedDesign,
  onAdd
}: {
  taxonomy: { id: string; label: string };
  terms: Array<{ id: string; label: string }>;
  chosen: string[];
  revision: number;
  /** What one entry is called ("post", "case study"). */
  entry: string;
  onToggle: (termId: string, on: boolean, label: string) => Promise<Sent | undefined>;
  protectedDesign: boolean;
  /** Absent where no term can be added: what is typed only finds one. */
  onAdd?: (label: string) => Promise<Sent | undefined>;
}) {
  const uid = useId();
  const [name, setName] = useState('');
  const group = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  /**
   * Ticks on their way, shown until the project has them: the latest click on each box (`seq`), and once it has landed
   * the revision it made, from which the project's own copy decides again.
   */
  const [pending, setPending] = useState<Record<string, { on: boolean; seq: number; landedAt?: number }>>({});
  const clicks = useRef(0);
  /**
   * Changes the project refused, each kept beside what it is about with a way to try it again, until it lands or is left:
   * a box's by its term, an add's by the name typed.
   */
  const [failures, setFailures] = useState<Failure[]>([]);
  const fail = (f: Failure) => setFailures((all) => [...all.filter((x) => failureKey(x) !== failureKey(f)), f]);
  const settle = (key: string) =>
    setFailures((all) => (all.some((x) => failureKey(x) === key) ? all.filter((x) => failureKey(x) !== key) : all));
  const chosenKey = chosen.join('\n');
  useEffect(() => {
    setPending((p) => {
      const kept = Object.entries(p).filter(
        ([id, x]) => x.landedAt === undefined || (revision < x.landedAt && x.on !== chosen.includes(id))
      );
      return kept.length === Object.keys(p).length ? p : Object.fromEntries(kept);
    });
  }, [chosenKey, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Tick or untick a box; true once the project has it. */
  const toggle = (id: string, on: boolean, label: string): Promise<boolean> => {
    const seq = ++clicks.current;
    setPending((p) => ({ ...p, [id]: { on, seq } }));
    return onToggle(id, on, label).then((r) => {
      const ok = !(r === null || (r && !r.ok));
      setPending((p) => {
        if (p[id]?.seq !== seq) return p;
        // Refused: the project's own state shows again. Landed: shown until the project's copy has caught up with it.
        if (r === null || (r && !r.ok)) {
          fail({ kind: 'toggle', id, on, label, why: refusalReason(r) });
          const { [id]: _gone, ...rest } = p;
          return rest;
        }
        settle(`toggle:${id}`);
        // Filed under it here: a refused try to file it under the same term by its name is answered too.
        if (on) settle(`add:${termNameKey(label)}`);
        // The project's copy may already be here, with this change or a later one: it decides from now.
        const landedAt = r?.revision ?? 0;
        if ((getState().snapshot?.revision ?? 0) >= landedAt) {
          const { [id]: _done, ...rest } = p;
          return rest;
        }
        return { ...p, [id]: { on, seq, landedAt } };
      });
      return ok;
    });
  };
  const ticked = (id: string) => (Object.hasOwn(pending, id) ? pending[id].on : chosen.includes(id));
  const noun = termSingular(taxonomy);
  const plural = inSentence(taxonomy.label);
  /** The chooser under the chips: the field that finds or adds a term, and the terms to tick. Closed until asked for. */
  const [open, setOpen] = useState(false);
  /** Which page of MANY_TERMS terms the chooser shows: a long list, or a broad match, is turned through, never piled up. */
  const [page, setPage] = useState(0);
  /** Turned since it opened or last cleared: the range is said on every turn, the first page's too. */
  const [turned, setTurned] = useState(false);
  /** What the entry was filed under when the chooser opened: listed after the rest while nothing is typed. */
  const [chosenAtOpen, setChosenAtOpen] = useState<string[]>([]);
  const opener = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = name.trim();
  const needle = termNameKey(typed);
  const refusedBox = (id: string) => failures.some((f) => f.kind === 'toggle' && f.id === id);
  const matches = needle ? terms.filter((t) => termNameKey(t.label).includes(needle)) : terms;
  // Nothing typed, the terms not yet chosen come first (the chips already say what is), then the chosen ones, ticked:
  // ordered as the chooser opened, so nothing moves while terms are ticked. Typed, the matches in the site's order.
  const listed = needle
    ? matches
    : [...terms.filter((t) => !chosenAtOpen.includes(t.id)), ...terms.filter((t) => chosenAtOpen.includes(t.id))];
  // A long list, or a broad match, shows a page of terms at a time with Previous and Next, so the chooser keeps its height.
  const pages = Math.max(1, Math.ceil(listed.length / MANY_TERMS));
  const at = Math.min(page, pages - 1);
  const onPage = listed.slice(at * MANY_TERMS, (at + 1) * MANY_TERMS);
  // A term whose change was refused stays in view, marked, until it lands or is left, whatever is typed or turned to:
  // after the page, never counted in it.
  const shown = [...onPage, ...terms.filter((t) => refusedBox(t.id) && !onPage.includes(t))];
  const same = typed ? terms.find((t) => termNameKey(t.label) === needle) : undefined;
  // Part of a name or more: Enter goes to the terms that match rather than making a new one of a few letters.
  const partial = !!needle && !same && matches.length > 0;
  // Typing a term's exact name and adding it files the entry under that term; one it is already under adds nothing.
  const canAdd = !!typed && !(same && ticked(same.id)) && (!!same || !!onAdd);
  const choose = !!same && !ticked(same.id);
  /** The name the last add filed the entry under: said while the entry is still under it and nothing else is typed. */
  const [added, setAdded] = useState<{ label: string; created: boolean } | null>(null);
  /**
   * Add the term typed, or again the one whose adding was refused (`retry`), whatever is typed now. A name that is
   * already a term chooses that term by its ID, as its box would, so choosing it never makes a new one.
   */
  const submit = async (retry?: { label: string; termId?: string }): Promise<boolean> => {
    if (!retry && !canAdd) return false;
    const label = retry?.label ?? typed;
    const existing = retry ? (retry.termId ? terms.find((t) => t.id === retry.termId) : undefined) : same;
    // A term chosen by name and gone since: still refused, for a fresh choice.
    if (retry?.termId && !existing) return false;
    const created = !existing;
    // From the field or its button, which a save can take the caret from (the button goes unavailable, the field moves).
    const hadFocus = !!group.current?.querySelector('.post-terms-add')?.contains(document.activeElement);
    const r = existing ? await onToggle(existing.id, true, existing.label) : onAdd ? await onAdd(label) : null;
    // Kept when refused, to try again, and said under the chips; anything typed meanwhile is never cleared.
    if (r === null || (r && !r.ok)) return (fail({ kind: 'add', label, termId: existing?.id, why: refusalReason(r) }), false);
    settle(`add:${termNameKey(label)}`);
    // Filed under an existing term this way: a refused tick of its box is answered too.
    if (existing) settle(`toggle:${existing.id}`);
    setName((n) => (n.trim() === label ? '' : n));
    setAdded({ label: existing?.label ?? label, created });
    if (hadFocus)
      requestAnimationFrame(
        () =>
          (!document.activeElement ||
            document.activeElement === document.body ||
            group.current?.querySelector('.post-terms-add')?.contains(document.activeElement)) &&
          field.current?.focus()
      );
    return true;
  };
  const picked = terms.filter((t) => ticked(t.id));
  // Each character spelled out, so two names never share an ID.
  const failedId = (f: Failure) => `${uid}-failed-${Array.from(failureKey(f), (c) => c.codePointAt(0)!.toString(36)).join('_')}`;
  /** Refusals being tried again: their line stays, its Try again unavailable, until the project answers. */
  const [retrying, setRetrying] = useState<string[]>([]);
  /** Said once more when a change tried again is refused again (its line already says what), cleared on the next change. */
  const [again, setAgain] = useState('');
  const retry = async (f: Failure, from: HTMLElement) => {
    const key = failureKey(f);
    if (retrying.includes(key)) return;
    setAgain('');
    setRetrying((r) => [...r, key]);
    const ok = await (f.kind === 'add' ? submit({ label: f.label, termId: f.termId }) : toggle(f.id, f.on, f.label));
    setRetrying((r) => r.filter((k) => k !== key));
    if (!ok) return setAgain(`Still not saved: “${f.label}”.`);
    // Landed, its line goes with the caret on it: once it has gone, back to what it was about.
    requestAnimationFrame(() => !from.isConnected && (!document.activeElement || document.activeElement === document.body) && backTo(f));
  };
  const refusalOf = (id: string) => failures.find((f) => f.kind === 'toggle' && f.id === id);
  /** What is typed, and what it last said, cleared; the list back at its first page. */
  const clearName = () => {
    setName('');
    setAdded(null);
    setAgain('');
    setPage(0);
    setTurned(false);
  };
  /** Open or close the chooser: opened, the caret goes to its field; closed, back to the button that opened it. */
  const show = (on: boolean) => {
    setOpen(on);
    if (on) setChosenAtOpen(chosen);
    if (!on) clearName();
    requestAnimationFrame(() => (on ? field.current : opener.current)?.focus());
  };
  /** The caret on the first term the list shows that matches what is typed (what Enter or the down arrow goes to). */
  const toList = () => {
    const first = shown.find((t) => matches.includes(t));
    if (first) list.current?.querySelector<HTMLInputElement>(`input[data-term="${CSS.escape(first.id)}"]`)?.focus();
  };
  const box = (t: { id: string; label: string }) => {
    const refusal = refusalOf(t.id);
    return (
      <label key={t.id} className={`post-term${refusal ? ' failed' : ''}`}>
        {/* Marked while a change to it was refused: the writer counts it as not saved, and Publish waits for it. */}
        <input
          type="checkbox"
          data-term={t.id}
          checked={ticked(t.id)}
          aria-invalid={!!refusal || undefined}
          aria-describedby={refusal ? failedId(refusal) : undefined}
          onChange={(e) => void toggle(t.id, e.target.checked, t.label)}
          // Enter ticks too, as Space does: it is what Enter in the field went here to do.
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            void toggle(t.id, !ticked(t.id), t.label);
          }}
        />
        <span>{t.label}</span>
      </label>
    );
  };
  /** Take a chosen term off with its chip, the caret on the next chip (or the Choose button when none is left). */
  const removeChip = (i: number, t: { id: string; label: string }) => {
    void toggle(t.id, false, t.label);
    requestAnimationFrame(() => {
      const left = group.current?.querySelectorAll<HTMLButtonElement>('.post-term-chip button');
      (left?.length ? left[Math.min(i, left.length - 1)] : opener.current)?.focus();
    });
  };
  /** After answering a refusal, the caret on the box it was about (the field, or the Choose button, when it is not shown). */
  const backTo = (f: Failure) =>
    requestAnimationFrame(() =>
      (
        (f.kind === 'toggle' && group.current?.querySelector<HTMLElement>(`input[data-term="${CSS.escape(f.id)}"]`)) ||
        field.current ||
        opener.current
      )?.focus()
    );
  const addRefused = typed ? failures.find((f) => f.kind === 'add' && termNameKey(f.label) === needle) : undefined;
  const lastAdded = added && terms.find((t) => termNameKey(t.label) === termNameKey(added.label));
  const cannotAdd = protectedDesign ? 'Unlock design editing to add one.' : 'Only the host can add one.';
  const matchCount = `${matches.length} ${matches.length === 1 ? noun : plural}`;
  // What Enter will do with what is typed, said as it changes (and what the last add did), so it never surprises.
  const hint = !typed
    ? lastAdded && ticked(lastAdded.id)
      ? added!.created
        ? `Added “${lastAdded.label}” and filed this ${entry} under it.`
        : `Filed this ${entry} under “${lastAdded.label}”.`
      : ''
    : same
      ? ticked(same.id)
        ? `This ${entry} is already filed under “${same.label}”.`
        : `Enter files this ${entry} under “${same.label}”.`
      : partial
        ? onAdd
          ? `${matchCount} ${matches.length === 1 ? 'matches. Enter moves to it' : 'match. Enter moves to the first'}, or Add makes “${typed}” a new ${noun}.`
          : `${matchCount} ${matches.length === 1 ? 'matches. Enter moves to it.' : 'match. Enter moves to the first.'}`
        : onAdd
          ? `${terms.length ? `No ${noun} matches. ` : ''}Enter adds “${typed}” and files this ${entry} under it.`
          : `No ${noun} is called “${typed}”. ${cannotAdd}`;
  // With nothing typed the line says what Enter will do with a name.
  const idle = terms.length
    ? onAdd
      ? `Enter files this ${entry} under a ${noun} by its exact name, or adds a new one.`
      : `Enter files this ${entry} under a ${noun} by its exact name. ${protectedDesign ? `Unlock design editing to add new ${plural}.` : `Only the host can add new ${plural}.`}`
    : `Enter adds it and files this ${entry} under it.`;
  const findId = `${uid}-find`;
  const addRow = (
    <div className="post-terms-add">
      <Search className="post-terms-find" aria-hidden="true" />
      <input
        ref={field}
        id={findId}
        className="input sm with-icon"
        aria-describedby={[addRefused && failedId(addRefused), `${uid}-hint`].filter(Boolean).join(' ')}
        maxLength={80}
        value={name}
        aria-invalid={!!addRefused || undefined}
        onChange={(e) => (setName(e.target.value), setAdded(null), setAgain(''), setPage(0), setTurned(false))}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (e.key === 'ArrowDown' && shown.some((t) => matches.includes(t))) return (e.preventDefault(), toList());
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (partial) return toList();
          void submit();
        }}
      />
      {(onAdd || terms.length > 0) && (
        // A guest only ever chooses: the button never offers to add what only the host can.
        <button type="button" className="btn btn-sm post-terms-add-btn" disabled={!canAdd} onClick={() => void submit()}>
          {choose || !onAdd ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />} {choose || !onAdd ? 'Select' : 'Add'}
        </button>
      )}
    </div>
  );
  // Seen under the field; heard through the status below, which stays in one place whether the chooser is open or not.
  const hintLine = (
    <p id={`${uid}-hint`} className="post-terms-hint">
      {hint || idle}
    </p>
  );
  const failedLine = (f: Failure) => (
    <p key={failureKey(f)} id={failedId(f)} className="field-error post-terms-failed" role="alert">
      {/* What was not saved, then why: the note the bar above the writer points to ("The note beside it says why"). */}
      <span>
        {f.kind === 'add' && !f.termId
          ? `“${f.label}” could not be added.`
          : f.kind === 'add' || f.on
            ? `This ${entry} could not be filed under “${f.label}”.`
            : `This ${entry} could not be taken out of “${f.label}”.`}
        {` ${f.why ?? 'It was not saved.'}`}
      </span>
      <span className="post-terms-failed-actions">
        <button
          type="button"
          className="link-btn"
          aria-disabled={retrying.includes(failureKey(f)) || undefined}
          onClick={(e) => void retry(f, e.currentTarget)}
        >
          Try again<span className="sr-only"> with “{f.label}”</span>
        </button>
        <button type="button" className="link-btn" onClick={() => (settle(failureKey(f)), backTo(f))}>
          Leave it<span className="sr-only"> for “{f.label}”</span>
        </button>
      </span>
    </p>
  );
  const panelId = `${uid}-chooser`;
  // "13–24 of 26": the page shown, of every term or of the matches.
  const range = `${at * MANY_TERMS + 1}–${Math.min(listed.length, (at + 1) * MANY_TERMS)} of ${listed.length}${needle ? (listed.length === 1 ? ' match' : ' matches') : ''}`;
  /** Turn to another page; the caret stays on Previous or Next, so turning again is one more press, and the range is said. */
  const turn = (to: number) => {
    if (to < 0 || to >= pages) return;
    setPage(to);
    setTurned(true);
  };
  const chooser = open && (
    <div
      id={panelId}
      className="post-terms-chooser"
      // Escape clears what is typed (the caret back in the field), then closes the chooser, the caret back on Choose.
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || isImeComposing(e)) return;
        e.preventDefault();
        e.stopPropagation();
        if (typed) return void (clearName(), field.current?.focus());
        show(false);
      }}
    >
      <label htmlFor={findId} className="post-terms-find-label">
        {!terms.length ? `New ${noun}` : onAdd ? `Find or add a ${noun}` : `Find a ${noun}`}
      </label>
      {addRow}
      {hintLine}
      {shown.length > 0 && (
        <div
          ref={list}
          className="post-terms-list"
          role="group"
          aria-label={`${taxonomy.label} to choose from`}
          // The arrows move through the terms as they are laid out, a row of columns at a time up and down; up from the
          // first row goes back to the field.
          onKeyDown={(e) => {
            if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
            const boxes = [...(list.current?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])];
            const i = boxes.indexOf(e.target as HTMLInputElement);
            if (i < 0) return;
            e.preventDefault();
            const cols = Math.max(1, getComputedStyle(list.current!).gridTemplateColumns.split(' ').filter(Boolean).length);
            const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' ? -cols : cols;
            const to = i + step;
            (to >= 0 ? boxes[Math.min(to, boxes.length - 1)] : field.current)?.focus();
          }}
        >
          {shown.map(box)}
        </div>
      )}
      {pages > 1 && (
        <div className="post-terms-pager">
          <span className="post-terms-range">{range}</span>
          <Tooltip label="Previous">
            <button
              type="button"
              className="icon-btn sm"
              aria-label={`Previous ${needle ? 'matches' : plural}`}
              // Unavailable at the first page but still focusable, so the caret is not lost from a button just pressed.
              aria-disabled={at === 0 || undefined}
              onClick={() => turn(at - 1)}
            >
              <ChevronLeft />
            </button>
          </Tooltip>
          <Tooltip label="Next">
            <button
              type="button"
              className="icon-btn sm"
              aria-label={`Next ${needle ? 'matches' : plural}`}
              aria-disabled={at === pages - 1 || undefined}
              onClick={() => turn(at + 1)}
            >
              <ChevronRight />
            </button>
          </Tooltip>
        </div>
      )}
    </div>
  );
  const count = !terms.length ? '' : picked.length ? `${picked.length} of ${terms.length} chosen` : 'None chosen';
  return (
    <div ref={group} className="post-terms" role="group" aria-labelledby={`${uid}-label`} data-taxonomy={taxonomy.id}>
      {/* One row: the grouping's name, how many it is filed under, and the button that opens the chooser, which stays in
          the same place however many chips wrap under it. */}
      <div className="post-terms-head">
        <span id={`${uid}-label`} className="post-terms-label">
          {taxonomy.label}
        </span>
        {count && (
          <span id={`${uid}-count`} className="post-terms-count">
            {count}
          </span>
        )}
        {(terms.length > 0 || onAdd) && (
          <button
            ref={opener}
            type="button"
            className="disclosure-trigger post-terms-choose"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            // Marked while a change is refused, open or closed, so the writer counts it as not saved and it is heard.
            aria-invalid={failures.length > 0 || undefined}
            aria-describedby={
              [count ? `${uid}-count` : '', !terms.length ? `${uid}-empty` : '', ...failures.map(failedId)].filter(Boolean).join(' ') ||
              undefined
            }
            onClick={() => show(!open)}
          >
            <DisclosureMark />
            {terms.length ? 'Choose' : `Add a ${noun}`}
            {terms.length > 0 && <span className="sr-only"> {plural}</span>}
          </button>
        )}
      </div>
      {/* Mounted from the start and in one place, so what it says is heard when it changes, chooser open or not. */}
      <span className="sr-only" role="status">
        {hint} {open && turned ? `${range} shown.` : ''} {again}
      </span>
      {/* What the entry is filed under, each removable. */}
      {picked.length > 0 && (
        <ul className="post-term-chips" aria-label={`Chosen ${plural}`}>
          {picked.map((t, i) => (
            <li key={t.id} className="post-term-chip">
              <Tooltip label={t.label} skip={untruncated}>
                <span className="ellipsis">{t.label}</span>
              </Tooltip>
              <Tooltip label="Remove">
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label={`Remove “${t.label}”`}
                  aria-describedby={refusalOf(t.id) ? failedId(refusalOf(t.id)!) : undefined}
                  onClick={() => removeChip(i, t)}
                >
                  <X />
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}
      {!terms.length && (
        <p id={`${uid}-empty`} className="post-terms-empty">
          {onAdd ? `No ${plural} yet.` : `No ${plural} yet. ${cannotAdd}`}
        </p>
      )}
      {/* A refused change is said here, under what it is about, whether the chooser is open or not. */}
      {failures.map(failedLine)}
      {chooser}
    </div>
  );
}

/** A refused change: a box ticked or unticked, or a name added, with why it was refused when that is known. */
type Failure = ({ kind: 'toggle'; id: string; on: boolean; label: string } | { kind: 'add'; label: string; termId?: string }) & {
  why?: string;
};
const failureKey = (f: Failure) => (f.kind === 'toggle' ? `toggle:${f.id}` : `add:${termNameKey(f.label)}`);

/**
 * Categories and tags of a collection, one grouping per tab: add a term, rename one (its address follows its name,
 * and the entries and lists of entries that use it follow it), or delete one, saying first how many entries it is on.
 */
export function TermsManager({ collectionId, onClose }: { collectionId: string; onClose: () => void }) {
  const snap = useStore((s) => s.snapshot);
  const uid = useId();
  const [tab, setTab] = useState('categories');
  /** Saves the rename open in the list, if one is: false when it could not be saved. */
  const finish = useRef<(() => Promise<boolean>) | null>(null);
  /** Off once the dialog is gone: a Done still waiting on a save then closes nothing, not a dialog opened since. */
  const shown = useRef(true);
  useEffect(
    () => (
      (shown.current = true),
      () => {
        shown.current = false;
      }
    ),
    []
  );
  const collection = snap?.state.collections[collectionId];
  if (!snap || !collection) return null;
  const groupings = postTaxonomies(collection);
  if (!groupings.length) return null;
  const current = groupings.some((g) => g.id === tab) ? tab : groupings[0].id;
  // Done keeps a name being typed in a rename: it is saved first, and the dialog stays open if it could not be.
  const done = async () => {
    if (finish.current && !(await finish.current())) return;
    if (shown.current) onClose();
  };
  return (
    <Modal
      title={termsManagerTitle(collection)}
      onClose={onClose}
      footer={
        <button className="btn btn-primary" onClick={() => void done()}>
          Done
        </button>
      }
    >
      <Tabs
        value={current}
        onChange={(v) => void (async () => (!finish.current || (await finish.current())) && setTab(v))()}
        label={termsManagerTitle(collection)}
        idBase={`${uid}-tabs`}
        options={groupings.map((g) => ({
          value: g.id,
          label: g.label,
          panel: () => <TermList key={g.id} collection={collection} taxonomy={g} finish={finish} />
        }))}
      />
    </Modal>
  );
}

function TermList({
  collection,
  taxonomy,
  finish
}: {
  collection: Collection;
  taxonomy: { id: string; label: string };
  /** Set to this list's rename while one is open, so Done can save it. */
  finish: { current: (() => Promise<boolean>) | null };
}) {
  const uid = useId();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ termId: string; text: string } | null>(null);
  /** The one category whose archive description is open to edit. */
  const [describing, setDescribing] = useState<string | null>(null);
  /** The name the last add made, said until something else is typed (or the term is gone). */
  const [made, setMade] = useState('');
  const addField = useRef<HTMLInputElement>(null);
  // Gone with its tab: Done never saves a rename from a list no longer shown.
  useEffect(() => () => void (finish.current = null), [finish]);
  const collectionId = collection.settings.id;
  const noun = termNoun(taxonomy.id);
  const terms = termsOf(collection, taxonomy.id);
  const entry = entryNounLower(collection);
  const entries = pluralNoun(entry);
  const count = (n: number) => entriesCount(collection, n);
  const state = useStore((s) => s.snapshot?.state);
  const site = state?.site;
  /** Terms renaming or deleting would change synced entries with (#6183): they stay as they are, new ones are added. */
  const holds = useMemo(
    () => (state ? syncedTermHolds(state, collectionId, taxonomy.id) : new Map<string, 'filed' | 'linked'>()),
    [state, collectionId, taxonomy.id]
  );
  /** Why a held term keeps its name and stays. */
  const holdNote = (hold: 'filed' | 'linked') =>
    hold === 'filed'
      ? `Synced ${entries} are filed under it, so it can’t be renamed or deleted here.`
      : `Synced text links to its archive, so it can’t be renamed or deleted here.`;
  const archiveTaxonomy = isArchiveGrouping(taxonomy.id) ? taxonomy.id : undefined;
  const archived = !!archiveTaxonomy && hasArchivePages(collection.settings) && collection.settings.termArchives !== false;
  // Only a category's archive has a description of its own to edit here; a tag's says the default wording.
  const describable = archived && archiveTaxonomy === 'categories';
  const archiveOf = (termId: string) =>
    archiveTaxonomy ? archiveRoute(collection.settings.route ?? '', { taxonomy: archiveTaxonomy, id: termId }, 1) : '';

  const taken = name.trim() ? termCalled(collection, taxonomy.id, name) : undefined;
  const create = async () => {
    const label = name.trim();
    if (!label || busy || taken) return;
    setBusy(true);
    const r = await commitOps([{ type: 'collection.createTerm', collectionId, taxonomyId: taxonomy.id, label }], `Add ${noun} “${label}”`);
    setBusy(false);
    if (!r?.ok) return;
    setName('');
    setMade(label);
    // The new row is last in the list: brought into view, the caret back in the field for the next name.
    const termId = (r.results?.[0] as { termId?: string } | undefined)?.termId;
    requestAnimationFrame(() => {
      if (termId) document.querySelector(`.term-row[data-term="${CSS.escape(termId)}"]`)?.scrollIntoView({ block: 'nearest' });
      const at = document.activeElement;
      if (!at || at === document.body || at.closest('.terms-add')) addField.current?.focus();
    });
  };
  const madeNow = made && terms.some((t) => t.label === made) ? `Added “${made}”.` : '';
  const addNote = taken ? `There is already a ${noun} called “${taken.label}”.` : madeNow;

  /** Focus a term's Rename button once the list has drawn, or the new-name field when it is gone. */
  const focusRow = (termId: string | undefined) =>
    requestAnimationFrame(() =>
      (
        (termId && document.querySelector<HTMLElement>(`.term-row[data-term="${CSS.escape(termId)}"] .term-rename-btn`)) ||
        addField.current
      )?.focus()
    );

  /** Stop renaming, the caret back on the term's Rename button. */
  const stopEditing = (termId: string) => {
    setEditing(null);
    setUnnamed(false);
    focusRow(termId);
  };

  /** Set when a rename was asked to save with no name, so the field says it needs one. */
  const [unnamed, setUnnamed] = useState(false);
  /** Another term already called what the rename says (a change of case to its own name is fine). */
  const clash = editing ? terms.find((t) => t.id !== editing.termId && termNameKey(t.label) === termNameKey(editing.text)) : undefined;
  /**
   * The save of the open rename, and which rename it is for: Done or a tab clicked while it is on its way waits for it
   * rather than being turned away (#6426). Kept once saved, for a click on a list not yet drawn without the rename.
   */
  const saving = useRef<{ of: typeof editing; saved: Promise<boolean> } | null>(null);
  /** Save the rename; true when it is saved or there was nothing to save. */
  const rename = async (): Promise<boolean> => {
    if (!editing) return true;
    if (saving.current?.of === editing) return saving.current.saved;
    const mine = { of: editing, saved: saveRename() };
    saving.current = mine;
    let ok = false;
    try {
      return (ok = await mine.saved);
    } finally {
      // Refused: the name can be corrected, or saved again as it is.
      if (!ok && saving.current === mine) saving.current = null;
    }
  };
  const saveRename = async (): Promise<boolean> => {
    if (!editing) return true;
    if (busy) return false;
    const label = editing.text.trim();
    const was = terms.find((t) => t.id === editing.termId);
    if (!was) return true;
    // Kept open, the caret in the field, which says why.
    const stay = () => (
      requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.term-row.editing .term-name-input')?.focus()),
      false
    );
    if (!label) return (setUnnamed(true), stay());
    if (clash) return stay();
    if (label === was.label) return (stopEditing(was.id), true);
    // A sync that filed synced entries under it, or linked to it, while the name was typed holds it now (#6183).
    const s = getState().snapshot;
    const hold = s ? syncedTermHolds(s.state, collectionId, taxonomy.id).get(was.id) : undefined;
    if (hold) return (toast(holdNote(hold), 'error'), stopEditing(was.id), true);
    setBusy(true);
    const r = await commitOps(
      [{ type: 'collection.renameTerm', collectionId, taxonomyId: taxonomy.id, termId: editing.termId, label }],
      `Rename ${noun} “${was.label}”`
    );
    setBusy(false);
    if (!r?.ok) return false;
    const to = (r.results?.[0] as { termId?: string } | undefined)?.termId ?? editing.termId;
    stopEditing(to);
    toast(`Renamed “${was.label}” to “${label}”`, 'info', undoAction(r));
    return true;
  };
  finish.current = editing ? rename : null;

  const remove = async (termId: string) => {
    const s = getState().snapshot;
    const c = s?.state.collections[collectionId];
    const all = termsOf(c, taxonomy.id);
    const term = all.find((t) => t.id === termId);
    if (!s || !c || !term) return;
    const hold = syncedTermHolds(s.state, collectionId, taxonomy.id).get(termId);
    if (hold) return toast(holdNote(hold), 'error');
    // A list of posts that chooses it would list nothing without it: said on the row, and again here if asked.
    const uses = termFeedUses(s.state, collectionId, taxonomy.id, termId);
    if (uses.length)
      return toast(
        `${uses.map((u) => u.where).join(', ')} ${uses.length === 1 ? 'lists' : 'list'} ${entries} by “${term.label}”. Choose something else there before deleting it.`,
        'error'
      );
    const n = entriesWithTerm(c, taxonomy.id, termId).length;
    const filed = n
      ? `${count(n)} ${n === 1 ? 'is' : 'are'} filed under it. ${n === 1 ? 'It stays' : 'They stay'}, without this ${noun}.`
      : `No ${entry} is filed under it.`;
    const ok = await confirmDialog({
      title: `Delete this ${noun}?`,
      body: archived ? `${filed} Its archive page, ${archiveOf(termId)}, goes with it.` : filed,
      confirmLabel: `Delete ${noun}`,
      danger: true,
      icon: 'delete',
      subject: term.label,
      details: [{ kind: 'undo', text: 'You can undo it.' }]
    });
    if (!ok) return;
    const at = all.findIndex((t) => t.id === termId);
    const neighbour = all[at + 1]?.id ?? all[at - 1]?.id;
    // Against the project the count was read from: a post filed under it meanwhile is counted again.
    const r = await commitOps(
      [{ type: 'collection.removeTerm', collectionId, taxonomyId: taxonomy.id, termId }],
      `Delete ${noun} “${term.label}”`,
      undefined,
      s.revision,
      { replanStale: true }
    );
    if (r && !r.ok) {
      if (r.error?.code === 'STALE_REVISION')
        toast(`The ${entries} changed while you were deciding. Delete it again to see how many are filed under it now.`, 'error');
      return;
    }
    if (r?.ok) {
      focusRow(neighbour);
      toast(`Deleted “${term.label}”`, 'info', undoAction(r));
    }
  };

  return (
    <div className="terms-panel" data-taxonomy={taxonomy.id}>
      <form
        className="terms-add"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <input
          ref={addField}
          className="input"
          placeholder={`New ${noun} name`}
          aria-label={`New ${noun} name`}
          aria-describedby={taken ? `${uid}-add-note` : undefined}
          aria-invalid={!!taken || undefined}
          maxLength={80}
          value={name}
          readOnly={busy}
          onChange={(e) => (setName(e.target.value), setMade(''))}
        />
        <button type="submit" className="btn" disabled={!name.trim() || busy || !!taken}>
          <Plus aria-hidden="true" /> Add {noun}
        </button>
      </form>
      <span className="sr-only" role="status">
        {addNote}
      </span>
      {taken ? (
        <p className="field-error terms-note" id={`${uid}-add-note`}>
          {addNote}
        </p>
      ) : (
        madeNow && (
          <p className="terms-made terms-note" aria-hidden="true">
            {madeNow}
          </p>
        )
      )}
      {!terms.length ? (
        <p className="terms-empty">{termsEmptyNote(collection, taxonomy)}</p>
      ) : (
        <ul className="terms-list" aria-label={taxonomy.label}>
          {terms.map((t) => {
            const n = entriesWithTerm(collection, taxonomy.id, t.id).length;
            const open = editing?.termId === t.id;
            const next = open
              ? termIdFor(
                  collection.settings.taxonomies?.[taxonomy.id]?.terms ?? {},
                  editing.text,
                  t.id,
                  assignedTermIds(collection, taxonomy.id)
                )
              : t.id;
            const moves = open && archived && editing.text.trim() && editing.text.trim() !== t.label && next !== t.id;
            const uses = state ? termFeedUses(state, collectionId, taxonomy.id, t.id) : [];
            const hold = holds.get(t.id);
            const description = collection.settings.taxonomies.categories?.terms[t.id]?.description ?? '';
            const describe = !open && describable && !!site && describing === t.id;
            const main = (
              <span className="term-main">
                {open ? (
                  <input
                    className="input sm term-name-input"
                    aria-label={`New name for “${t.label}”`}
                    aria-describedby={
                      clash || (unnamed && !editing.text.trim()) ? `${uid}-${t.id}-clash` : moves ? `${uid}-${t.id}-moves` : undefined
                    }
                    aria-invalid={!!clash || (unnamed && !editing.text.trim()) || undefined}
                    maxLength={80}
                    value={editing.text}
                    readOnly={busy}
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setEditing({ termId: t.id, text: e.target.value })}
                  />
                ) : (
                  <span className="term-label ellipsis">{t.label}</span>
                )}
                <span className="term-facts">
                  <span className="term-meta">
                    {count(n)}
                    {archived && !moves ? `, listed at ${archiveOf(t.id)}` : ''}
                  </span>
                  {!open && describable && site && (
                    <button
                      type="button"
                      className="term-describe"
                      aria-expanded={describe}
                      aria-controls={`${uid}-${t.id}-describe`}
                      onClick={() => (
                        setDescribing(describe ? null : t.id),
                        describe ||
                          requestAnimationFrame(() =>
                            document.getElementById(`${uid}-${t.id}-describe`)?.querySelector('textarea')?.focus()
                          )
                      )}
                    >
                      <ChevronRight className="term-describe-chevron" aria-hidden="true" />
                      Description<span className="sr-only"> of the “{t.label}” archive</span>
                      {!describe && (
                        <span className={`term-describe-value ellipsis${description ? ' set' : ''}`}>
                          {description ? description : 'Default wording'}
                        </span>
                      )}
                    </button>
                  )}
                </span>
                {open && (clash || (unnamed && !editing.text.trim())) && (
                  <span className="field-error term-clash" id={`${uid}-${t.id}-clash`} role="alert">
                    {clash ? `There is already a ${noun} called “${clash.label}”.` : `Enter a ${noun} name.`}
                  </span>
                )}
                {moves && !clash && (
                  <span className="term-moves" id={`${uid}-${t.id}-moves`}>
                    Its archive moves from {archiveOf(t.id)} to {archiveOf(next)}. Its {entries} and lists of {entries} follow it.
                  </span>
                )}
                {hold && !open && (
                  <span className="term-blocked" id={`${uid}-${t.id}-synced`}>
                    {holdNote(hold)}
                  </span>
                )}
                {!hold && uses.length > 0 && !open && (
                  <span className="term-blocked" id={`${uid}-${t.id}-blocked`}>
                    {uses.map((u) => u.where).join(', ')} {uses.length === 1 ? 'lists' : 'list'} {entries} by it. Choose something else
                    there to delete it.
                  </span>
                )}
                {describe && (
                  <span className="term-describe-field" id={`${uid}-${t.id}-describe`}>
                    <DraftInput
                      multiline
                      rows={2}
                      className="textarea"
                      limit={TEXT_LIMITS.pageDescription}
                      keep={`collection:${collectionId}:category:${t.id}:description`}
                      keepWhile={() => {
                        // Only while the category has its archive, so a draft hidden by turning archives off is offered to copy.
                        const c = getState().snapshot?.state.collections[collectionId];
                        return (
                          !!c &&
                          hasArchivePages(c.settings) &&
                          c.settings.termArchives !== false &&
                          Object.hasOwn(c.settings.taxonomies?.categories?.terms ?? {}, t.id)
                        );
                      }}
                      ariaLabel={`Archive description of “${t.label}”, for search engines and link previews`}
                      value={description}
                      placeholder={defaultArchiveDescription(
                        { site: site!, pages: state?.pages ?? {}, collections: { [collectionId]: collection } },
                        collectionId,
                        { taxonomy: 'categories', id: t.id }
                      )}
                      onCommit={(v) =>
                        commitOps(
                          [
                            {
                              type: 'collection.update',
                              collectionId,
                              termSearch: { taxonomyId: 'categories', termId: t.id, description: v }
                            }
                          ],
                          `Change the “${t.label}” archive description`
                        )
                      }
                    />
                    <span className="term-describe-hint">
                      For search engines and link previews of {archiveOf(t.id)}. Left empty, they get the wording shown.
                    </span>
                  </span>
                )}
              </span>
            );
            const actions = open ? (
              <span className="term-actions">
                <Tooltip label="Save">
                  <button type="submit" className="icon-btn sm" aria-label="Save name" disabled={!editing.text.trim() || busy || !!clash}>
                    <Check />
                  </button>
                </Tooltip>
                <Tooltip label="Cancel">
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label="Cancel renaming"
                    disabled={busy}
                    onClick={() => stopEditing(t.id)}
                  >
                    <X />
                  </button>
                </Tooltip>
              </span>
            ) : (
              <span className="term-actions">
                <Tooltip label="Rename">
                  <button
                    className="icon-btn sm term-rename-btn"
                    aria-label={`Rename “${t.label}”`}
                    aria-disabled={!!hold || undefined}
                    aria-describedby={hold ? `${uid}-${t.id}-synced` : undefined}
                    onClick={() =>
                      !hold &&
                      void (async () =>
                        (!editing || (await rename())) && (setDescribing(null), setEditing({ termId: t.id, text: t.label })))()
                    }
                  >
                    <Pencil />
                  </button>
                </Tooltip>
                <Tooltip label="Delete">
                  <button
                    className="icon-btn sm"
                    aria-label={`Delete “${t.label}”`}
                    aria-disabled={!!hold || uses.length > 0 || undefined}
                    aria-describedby={hold ? `${uid}-${t.id}-synced` : uses.length ? `${uid}-${t.id}-blocked` : undefined}
                    onClick={() => void remove(t.id)}
                  >
                    <Trash2 />
                  </button>
                </Tooltip>
              </span>
            );
            return (
              <li key={t.id} className={`term-row${open ? ' editing' : ''}`} data-term={t.id}>
                {open ? (
                  <form
                    className="term-rename"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void rename();
                    }}
                    onKeyDown={(e) => {
                      // A save on its way finishes first: dropped now, its answer would end whatever rename came next.
                      if (e.key === 'Escape' && !isImeComposing(e)) (e.stopPropagation(), !busy && stopEditing(t.id));
                    }}
                  >
                    {main}
                    {actions}
                  </form>
                ) : (
                  <>
                    {main}
                    {actions}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
