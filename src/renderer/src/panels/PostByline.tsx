import './PostByline.css';
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Link2, Pencil, X } from 'lucide-react';
import { creditKey, creditTextProblem, HOST_AUTHOR_CREDITS, isProfileCredit, newAuthorId, projectAuthors } from '@shared/authors';
import type { EditOperation } from '@shared/ops';
import type { AuthorProfile, Collection, EntryAuthorCredit, EntryDoc, ProjectState } from '@shared/types';
import { isImeComposing } from '../lib/ime';
import { usePanelReveal } from '../lib/hideable';
import { retainRefused, trackApply } from '../lib/pending';
import {
  addCreditProblem,
  authorLabel,
  creditsOf,
  guestMayCredit,
  movedCredit,
  offeredAuthors,
  renamedCredit,
  sameCredit,
  sharedNames,
  withCredit,
  withoutCredit
} from '../lib/bylines';
import { getState, markDraft, shownAt } from '../store';
import { Field, revealable, SwitchRow } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { AuthorAvatar, CreditMark } from '../components/AuthorAvatar';

/** What the combobox offers for what is typed: an author of the directory, a name for this post alone, or a new author. */
type BylineOption =
  | { kind: 'author'; authorId: string; name: string; detail?: string; address?: string; separate?: boolean }
  | { kind: 'written'; text: string; separate?: boolean }
  | { kind: 'create'; text: string; separate?: boolean; namesake?: boolean };

/** The answer to a change sent at a revision, as the writer's sendAt gives it. */
type Sent = { ok: boolean; revision: number; error?: { code: string; message?: string } } | null;

/** What a change makes of the credits as the project has them: the new byline (null for none), or why it cannot. */
type Made = EntryAuthorCredit[] | null | { problem: string };

/**
 * How long a change keeps being worked out again while other saves (a field saved as the author pauses, another
 * writer's) move the project on, before it is refused. From the click, as the post's categories have it (PostTerms).
 */
const STALE_FOR_MS = 6_000;

/**
 * A post's byline (#4331): its credits in order, each an author of the site's directory or a name written out for this
 * post alone, with one combobox to add another (an author, a new author, or a name), and each credit moved, renamed
 * (a name written out) or taken away. A live session's guest writes names out, and never changes which of the
 * directory's authors the post credits or their order (guestEntryChange); the directory itself is the host's.
 *
 * Every change is worked out from the post's credits as the project has them, and sent checked against that revision,
 * so it never writes over a change saved meanwhile (another writer's, in a live session): moved on, it is worked out
 * again from the project's newer copy. A credit is named by who it is, never by where it was drawn.
 *
 * `sendAt` and `track` are the writer's (it follows its saves); `refused` counts a change the byline could not save, so
 * an action its blur came from (Add to next publish) stops. `locked`: the post takes no change here.
 */
export function PostByline({
  state,
  collection,
  entry,
  noun,
  pluralNoun,
  guest,
  locked,
  sendAt,
  track,
  refused
}: {
  state: ProjectState;
  collection: Collection;
  entry: EntryDoc;
  /** What one entry is called, in lowercase ("post"), and more than one ("posts"). */
  noun: string;
  pluralNoun: string;
  guest: boolean;
  locked: boolean;
  sendAt: (ops: EditOperation[], label: string, revision: number) => Promise<Sent>;
  track: <T>(change: Promise<T>) => Promise<T>;
  refused: () => void;
}) {
  const id = useId();
  const inputId = `${id}-input`;
  const listId = `${id}-list`;
  const renameErrorId = `${id}-rename-error`;
  const renameNoteId = `${id}-rename-note`;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  /** Whether the keyboard or pointer has moved through the list since the text last changed. */
  const [stepped, setStepped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The name written out being renamed (`from`, as it was written), the text typed for it, and why it was not saved. */
  const [renaming, setRenaming] = useState<{ from: string; text: string; error?: string } | null>(null);
  /** Said to screen readers once a credit has moved, or a change was refused. */
  const [moved, setMoved] = useState('');
  /** Whether the name in the field is the one a choice was refused for: only that marks the field, not another refusal. */
  const [refusedName, setRefusedName] = useState(false);
  /** Which of several authors the byline credits new posts would go to, while new posts go to none of them. */
  const [defaultPick, setDefaultPick] = useState<string | null>(null);
  /** Whether the combobox has focus: a name typed there and left is not a credit until it is chosen (#5747). */
  const [focused, setFocused] = useState(false);
  /** The name a choice on its way is crediting, as typed: not held while it saves (#5747). */
  const [sending, setSending] = useState<string | null>(null);
  const reveal = usePanelReveal();
  const input = useRef<HTMLInputElement>(null);
  const busyNow = useRef(false);
  /** The name a rename on its way is renaming. */
  const renameSending = useRef<string | null>(null);
  /** Why the last change was given up: a rename refused says it in its own row. */
  const lastRefusal = useRef<string | null>(null);
  const authors = projectAuthors(state);
  const credits = creditsOf(entry);
  const collectionId = collection.settings.id;
  const entryId = entry.id;
  const disabled = locked;

  /** A credit's name as the byline shows it: an author the directory no longer has is said to be missing, never shown by ID. */
  const nameOf = (c: EntryAuthorCredit) =>
    isProfileCredit(c) ? (Object.hasOwn(authors, c.authorId) ? authors[c.authorId].name : 'Missing author') : c.credit;
  /** Where each credit's row is: by who it is, so a row keeps its element (and the focus in it) as it moves. */
  const rowKeys = (() => {
    const seen = new Map<string, number>();
    return credits.map((c) => {
      const k = isProfileCredit(c) ? `a:${c.authorId}` : `w:${creditKey(c.credit)}`;
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      return n ? `${k}:${n}` : k;
    });
  })();
  /** Said to screen readers: emptied first, so the same words said twice (a refusal met again) are said again. */
  const announce = (message: string) => {
    setMoved('');
    requestAnimationFrame(() => setMoved(message));
  };
  /** Focus on a credit's control once the byline is drawn again: `act` on the row `key`, else its other move, else Add. */
  const refocus = (key: string | undefined, acts: string[]) =>
    requestAnimationFrame(() => {
      const row = key ? document.querySelector(`#${CSS.escape(id)}-credits [data-credit="${CSS.escape(key)}"]`) : null;
      for (const act of acts) {
        const b = row?.querySelector<HTMLButtonElement>(`[data-act="${act}"]`);
        if (b && !b.disabled) return b.focus();
      }
      input.current?.focus();
    });

  /**
   * Send what `plan` makes of the project as it is now, at its revision, again from the newer copy if the project moved
   * on meanwhile; one change at a time. Whether it was saved; why not is said beside the field.
   */
  const commit = async (plan: (now: ProjectState) => { ops: EditOperation[]; label: string } | { problem: string } | null) => {
    if (locked || busyNow.current) return false;
    busyNow.current = true;
    setBusy(true);
    setError(null);
    lastRefusal.current = null;
    const opening = getState().snapshot?.workspaceKey;
    const until = performance.now() + STALE_FOR_MS;
    /** Why the byline itself gave the change up, as opposed to a write the project refused (followed where it is sent). */
    let own: string | null = null;
    const fail = (message: string, byline = true) => {
      lastRefusal.current = message;
      // Said as it happens: the field's own note is read only when it is next focused. A rename says it in its row.
      if (!renameSending.current) {
        setError(message);
        announce(message);
      }
      refused();
      if (byline) own = message;
      return false;
    };
    let settle: () => void = () => {};
    // Followed from the moment it is asked for, its retries included: Publish, Save draft and closing the project wait
    // for it, and closing hears when the byline gave it up. A write the project refused is followed, and told, as it is sent.
    trackApply(
      new Promise<void>((r) => (settle = r)).then(() =>
        own ? { ok: false, message: `A byline change was not saved. ${own}` } : { ok: true }
      )
    );
    try {
      return await track(
        (async () => {
          for (let tries = 0; ; tries++) {
            const now = getState().snapshot;
            if (!now || now.workspaceKey !== opening) return fail('The project was closed before the byline was saved.');
            const planned = plan(now.state);
            if (!planned) return false;
            if ('problem' in planned) return fail(planned.problem);
            const r = await sendAt(planned.ops, planned.label, now.revision);
            if (r?.ok) return true;
            if (!r || r.error?.code !== 'STALE_REVISION') return fail(r?.error?.message ?? 'The byline was not changed.', false);
            // Moved on (another save landed first): worked out again once the project's newer copy is here.
            const left = until - performance.now();
            const shown = left > 0 && (await shownAt(Math.max(r.revision, now.revision + 1), now.workspaceKey, left));
            if (!shown || performance.now() >= until) return fail('The project kept changing while the byline was saving. Try again.');
            if (tries >= 3) await new Promise((done) => setTimeout(done, Math.min(50 * (tries - 2), 250)));
          }
        })()
      );
    } finally {
      settle();
      busyNow.current = false;
      setBusy(false);
    }
  };

  /** Change the post's credits to what `make` makes of them as the project has them now, with `also` before it. */
  const change = (make: (now: EntryAuthorCredit[]) => Made, label: string, also: EditOperation[] = []) =>
    commit((now) => {
      const e = now.collections[collectionId]?.entries[entryId];
      if (!e) return { problem: `This ${noun} is no longer in the project.` };
      const was = creditsOf(e);
      const next = make(was);
      if (next && !Array.isArray(next)) return next.problem ? next : null;
      if (guest && !guestMayCredit(was, next)) return { problem: HOST_AUTHOR_CREDITS };
      return { ops: [...also, { type: 'entry.update', collectionId, entryId, authors: next } as EditOperation], label };
    });

  /** Where `credit` stands in `now`, or why it can't be changed: gone or changed since it was drawn. */
  const placeOf = (now: EntryAuthorCredit[], credit: EntryAuthorCredit) => now.findIndex((c) => sameCredit(c, credit));
  const GONE = { problem: 'That credit changed meanwhile. Check the byline and try again.' };
  /** Whether `now` is the byline as drawn: a change to the whole of it is made only to what the author saw. */
  const asDrawn = (now: EntryAuthorCredit[], drawn: EntryAuthorCredit[]) =>
    now.length === drawn.length &&
    now.every((c, i) => {
      const d = drawn[i];
      // Exactly: a name respelled elsewhere ("Guest writer") is not the one the author saw.
      return isProfileCredit(c) ? isProfileCredit(d) && d.authorId === c.authorId : !isProfileCredit(d) && d.credit === c.credit;
    });
  const BYLINE_MOVED = { problem: 'The byline changed meanwhile. Check it and try again.' };

  // What the combobox offers: the directory's authors who still write and are not credited yet (for the host), then,
  // for text typed, that name written out for this post, and (for the host) a new author by that name.
  const typed = query.replace(/\s+/g, ' ').trim();
  const needle = typed.toLowerCase();
  // Names compared as bylines compare them (case, spacing and Unicode form aside), so a name pasted in another form still
  // finds its author.
  const typedKey = creditKey(typed);
  const credited = new Set(credits.filter(isProfileCredit).map((c) => c.authorId));
  const offered = guest ? [] : offeredAuthors(state).filter((a) => !credited.has(a.id));
  // Names the directory's people share, whether or not they are offered here: each of them is named with their address.
  const shared = sharedNames(authors);
  const twinOf = (a: { name: string }) => shared.has(creditKey(a.name));
  /** The names written out in the byline, as creditKey compares them. */
  const written = new Set(credits.filter((c) => !isProfileCredit(c)).map((c) => creditKey((c as { credit: string }).credit)));
  /** The names of the directory's people the byline credits, compared the same way. */
  const linked = new Set(
    credits.flatMap((c) => (isProfileCredit(c) && Object.hasOwn(authors, c.authorId) ? [creditKey(authors[c.authorId].name)] : []))
  );
  /** A written name being renamed to the name of an author the byline credits: a second credit by that name. */
  const renamingTo = renaming ? renaming.text.replace(/\s+/g, ' ').trim() : '';
  const renamingToLinked = !!renamingTo && linked.has(creditKey(renamingTo));
  const options: BylineOption[] = offered
    .filter((a) => !typed || creditKey(a.name).includes(typedKey) || a.slug.toLowerCase().includes(needle))
    .map((a) => ({
      kind: 'author' as const,
      authorId: a.id,
      name: a.name,
      detail: a.role,
      // Two authors with one name are told apart by their address.
      address: twinOf(a) ? a.slug : undefined,
      // Their name is written out in the byline already: choosing them adds them beside it, and says so first.
      separate: written.has(creditKey(a.name))
    }));
  /** The name typed is written out in the byline already: nothing to add, and said when nothing else is offered for it. */
  const already = !!typed && written.has(typedKey);
  /** The name typed is an author's the byline credits already: written out too, it would be a second credit. */
  const linkedAlready = !!typed && linked.has(typedKey);
  if (typed) {
    // An author offered above by that very name is the one meant; otherwise a new author may take it. A name already
    // written out in the byline is not offered again: there is nothing to add.
    const exact = options.some((o) => o.kind === 'author' && creditKey(o.name) === typedKey);
    // Beside an author by that name, it is a second credit, and says so first.
    if (!already) options.push({ kind: 'written', text: typed, separate: linkedAlready });
    // A new author by a name the byline holds already is credited beside it; by a name of the directory's (an author
    // credited here, or retired), they are another person by it. Each says so first.
    if (!guest && !exact) {
      const namesake = Object.values(authors).some((a) => creditKey(a.name) === typedKey);
      options.push({ kind: 'create', text: typed, separate: already || linkedAlready, namesake });
    }
  }
  /**
   * The one author of the directory a name written out could be (#6847): the same name, offered, not credited yet. Its
   * row says it is not linked to them, and links it in place for the host, so the post is listed on their page.
   */
  const profileFor = (c: EntryAuthorCredit): AuthorProfile | undefined => {
    // A name two of the directory's people share (one of them credited or retired, even) is never linked by name: which
    // of them it meant is the author's to say, from the list.
    if (guest || isProfileCredit(c) || shared.has(creditKey(c.credit))) return undefined;
    const matches = offered.filter((a) => creditKey(a.name) === creditKey(c.credit));
    return matches.length === 1 ? matches[0] : undefined;
  };
  /**
   * A name the byline holds already is never added again by Enter alone: nothing is chosen in the list for it until the
   * keyboard or the pointer moves to a choice, and Enter says why.
   */
  const unchosen = already || linkedAlready;
  const at = unchosen && !stepped ? -1 : Math.min(active, Math.max(0, options.length - 1));

  // A name typed and not chosen is no credit (#5747): while it is in the field, the project is not saved (the toolbar
  // never says Saved, and an export or leaving the project stops and says why); once focus leaves it, the field is
  // marked as holding it, so the writer counts the post as not saved (Publish and Add to next publish wait) and the
  // export's refusal leads back here. Nothing is chosen for it: a partial search never becomes an author or a credit.
  const draftKey = `byline:${id}`;
  const held = !!typed && !focused && sending !== query;
  const alreadyNote = `“${typed}” is written out in this byline already. Clear the field, or type another name.`;
  const inBylineNote = `“${typed}” is ${already ? 'written out' : 'credited'} in this byline already. Choose from the list to add a separate credit, or clear the field.`;
  const heldNote = held
    ? unchosen
      ? options.length
        ? inBylineNote
        : alreadyNote
      : `“${typed}” is not in the byline yet. Choose how to credit it from the list, or clear the field.`
    : null;
  // While the post takes no change here (a live session paused), the name stays as typed, and is no draft until it can be
  // chosen again.
  const drafted = !!typed && !disabled;
  useEffect(() => markDraft(draftKey, drafted), [draftKey, drafted]);
  useEffect(() => {
    const el = input.current;
    // Gone back to from the toolbar or an export's refusal, with the details shown first when they are put away.
    if (heldNote && drafted && el) retainRefused(draftKey, heldNote, revealable(el, reveal, draftKey));
    else retainRefused(draftKey, null);
  }, [draftKey, heldNote, drafted, reveal]);
  useEffect(
    () => () => {
      retainRefused(draftKey, null);
      markDraft(draftKey, false);
    },
    [draftKey]
  );
  const shown = open && !disabled && options.length > 0;
  // Typed again with nothing left to offer for it (a guest, who adds only names written out): said under the field now.
  const alreadyShown = already && !options.length && !held ? alreadyNote : null;
  // Said aloud as it appears, as a refusal is: it is under the field, which is read only when next focused.
  useEffect(() => {
    if (alreadyShown) announce(alreadyShown);
  }, [alreadyShown]); // eslint-disable-line react-hooks/exhaustive-deps
  const optionId = (i: number) => `${id}-o${i}`;
  // The active choice kept in view as the keyboard moves through a long list.
  useEffect(() => {
    if (shown && at >= 0) document.getElementById(optionId(at))?.scrollIntoView({ block: 'nearest' });
  }, [shown, at]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = async (o: BylineOption) => {
    if (busyNow.current) return;
    const queryAt = query;
    if (o.kind !== 'author') {
      const problem = creditTextProblem(o.text);
      // Refused: the list closes off the reason, said under the field and aloud, and the field is marked for it.
      if (problem) return (setError(problem), announce(problem), setRefusedName(true), setOpen(false));
    }
    // A new author and their credit go in one change: one Undo takes both back.
    let credit: EntryAuthorCredit;
    let also: EditOperation[] = [];
    if (o.kind === 'author') credit = { authorId: o.authorId };
    else if (o.kind === 'create') {
      const made = newAuthorId();
      credit = { authorId: made };
      also = [{ type: 'author.create', authorId: made, name: o.text } as EditOperation];
    } else credit = { credit: o.text };
    setSending(queryAt);
    const ok = await change(
      (now) => {
        const problem = addCreditProblem(now, credit, authors);
        return problem ? { problem } : withCredit(now, credit);
      },
      o.kind === 'create' ? `Add ${o.text} to the site’s authors` : `Change ${noun} byline`,
      also
    );
    // Text typed while it was saving is the next name, kept.
    if (ok) {
      setQuery((q) => (q === queryAt ? '' : q));
      setActive(0);
      setRefusedName(false);
      // Saved: nothing typed is left unsaved, told now rather than once the field is drawn again (a save waiting on it).
      if (input.current?.value === queryAt) markDraft(draftKey, false);
    } else if (input.current?.value === queryAt) {
      // Refused: the list closes off the reason, said under the field, and the field is marked while it holds the name. A
      // newer name typed meanwhile is not the one refused: its list and field are left as they are.
      setOpen(false);
      setRefusedName(true);
    }
    setSending(null);
  };

  const keys = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return setOpen(true);
      const last = options.length - 1;
      if (last < 0) return;
      setStepped(true);
      setActive(e.key === 'ArrowDown' ? (at >= last ? 0 : at + 1) : at <= 0 ? last : at - 1);
    } else if (e.key === 'Enter') {
      if (!shown || e.repeat) return;
      e.preventDefault();
      if (at < 0) {
        // Already in the byline, and nothing chosen: said, and the list closes off the reason until a choice is made.
        setError(inBylineNote);
        announce(inBylineNote);
        setRefusedName(true);
        setOpen(false);
        return;
      }
      void pick(options[at]);
    } else if (e.key === 'Escape' && (open || query)) {
      e.preventDefault();
      e.stopPropagation();
      if (open) setOpen(false);
      else {
        // Cleared, the name a refusal was about goes with it.
        setQuery('');
        setError(null);
        setRefusedName(false);
      }
    }
  };

  /** Whether a guest may make `next` of the byline as drawn: the host may make any. */
  const may = (next: EntryAuthorCredit[] | null) => !guest || guestMayCredit(credits, next);

  const move = async (credit: EntryAuthorCredit, by: -1 | 1, key: string) => {
    const who = isProfileCredit(credit) && Object.hasOwn(authors, credit.authorId) ? authors[credit.authorId] : undefined;
    const name = who ? authorLabel(who, shared) : nameOf(credit);
    let place = 0;
    let of = 0;
    const ok = await change((now) => {
      const i = placeOf(now, credit);
      if (i < 0) return GONE;
      place = i + by + 1;
      of = now.length;
      return movedCredit(now, i, by) ?? GONE;
    }, `Change ${noun} byline`);
    if (ok) {
      announce(`${name} moved to place ${place} of ${of}.`);
      // Focus goes with the credit, on the same move while it can go on, the other once it reaches an end.
      refocus(key, by < 0 ? ['earlier', 'later'] : ['later', 'earlier']);
    }
  };

  const remove = async (credit: EntryAuthorCredit, index: number) => {
    const ok = await change((now) => {
      const i = placeOf(now, credit);
      return i < 0 ? GONE : withoutCredit(now, i);
    }, `Change ${noun} byline`);
    // Focus goes to the credit that took its place, or the one before it, or the field once none is left.
    if (ok) refocus(rowKeys[index + 1] ?? rowKeys[index - 1], ['remove']);
  };

  /** A name written out replaced, where it stands, by the directory's author of that name, so the post is listed on their page. */
  const link = async (credit: EntryAuthorCredit, author: AuthorProfile) => {
    const ok = await change((now) => {
      const i = placeOf(now, credit);
      if (i < 0 || now.some((c) => isProfileCredit(c) && c.authorId === author.id)) return GONE;
      const next = [...now];
      next[i] = { authorId: author.id };
      return next;
    }, `Link ${noun} byline to ${author.name}`);
    if (ok) {
      announce(`${authorLabel(author, shared)} is credited from the site’s authors now.`);
      refocus(`a:${author.id}`, ['remove']);
    }
  };

  // A name being renamed that is renamed or taken away elsewhere meanwhile: its field goes, so what was typed is said.
  const renamingGone = !!renaming && !credits.some((c) => !isProfileCredit(c) && c.credit === renaming.from);
  useEffect(() => {
    if (!renaming || !renamingGone || renameSending.current === renaming.from) return;
    setRenaming(null);
    if (renaming.text.trim() && renaming.text.trim() !== renaming.from) {
      setError(`“${renaming.from}” changed elsewhere while it was renamed, so “${renaming.text.trim()}” was not saved.`);
      refused();
    }
  }, [renamingGone]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Focus back on a rename's button once it is drawn again. */
  const toRenameButton = (name: string) =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`#${CSS.escape(id)}-credits [data-rename="${CSS.escape(creditKey(name))}"]`)?.focus()
    );

  const rename = async (refocus = false) => {
    if (!renaming) return;
    const { from, text } = renaming;
    if (busyNow.current) {
      // Left while another change saves: a new name is not saved yet, so what its blur came from (Add to next publish)
      // stops, and the field says why.
      const t = text.replace(/\s+/g, ' ').trim();
      if (renameSending.current !== from && t && t !== from) {
        setRenaming({ from, text, error: 'Not saved yet. Press Enter to save the new name.' });
        refused();
      }
      return;
    }
    const t = text.replace(/\s+/g, ' ').trim();
    // Emptied, it is left as it was: taking a credit away is Remove's.
    if (!t || t === from) {
      setRenaming(null);
      if (refocus) toRenameButton(from);
      return;
    }
    const problem =
      creditTextProblem(t) ??
      (credits.some((c) => !isProfileCredit(c) && c.credit !== from && creditKey(c.credit) === creditKey(t))
        ? `“${t}” is already in the byline.`
        : null);
    if (problem) {
      setRenaming({ from, text, error: problem });
      refused();
      return;
    }
    renameSending.current = from;
    // The name as it was spelled when the rename began: respelled elsewhere meanwhile, the newer spelling is never written over.
    const ok = await change((now) => {
      const i = now.findIndex((c) => !isProfileCredit(c) && c.credit === from);
      return i < 0 ? GONE : (renamedCredit(now, i, t) ?? GONE);
    }, `Change ${noun} byline`).finally(() => (renameSending.current = null));
    // Kept as typed until it is saved: a refusal leaves the text to fix or try again.
    if (ok) {
      setRenaming(null);
      if (refocus) toRenameButton(t);
    } else {
      // Renamed or taken away elsewhere meanwhile, its field has gone: what was typed is said instead.
      const e = getState().snapshot?.state.collections[collectionId]?.entries[entryId];
      if (!creditsOf(e).some((c) => !isProfileCredit(c) && c.credit === from)) {
        setRenaming(null);
        const said = `“${from}” changed elsewhere while it was renamed, so “${t}” was not saved.`;
        setError(said);
        announce(said);
      } else {
        // Why, in the row being renamed (its alert says it), not under the whole byline.
        const reason = lastRefusal.current ?? 'The new name was not saved.';
        setRenaming((r) => (r && r.from === from ? { ...r, error: reason } : r));
      }
    }
  };

  // The collection's default for new posts: one of the directory's authors this byline credits, who still writes.
  const defaultId = collection.settings.defaultAuthorId;
  const eligible = credits.filter(isProfileCredit).filter((c) => Object.hasOwn(authors, c.authorId) && !authors[c.authorId].retired);
  const isDefault = !!defaultId && eligible.some((c) => c.authorId === defaultId);
  const chosenDefault = isDefault ? defaultId : (eligible.find((c) => c.authorId === defaultPick) ?? eligible[0])?.authorId;
  const setDefault = (authorId: string | null) => {
    const shownDefault = defaultId ?? null;
    return commit((now) => {
      // Changed meanwhile (another post's byline, another writer): the author for new posts is never chosen over that.
      const c = now.collections[collectionId];
      if (!c) return { problem: 'This collection is no longer in the project.' };
      if ((c.settings.defaultAuthorId ?? null) !== shownDefault)
        return { problem: `The author for new ${pluralNoun} changed meanwhile. Check it and try again.` };
      return {
        ops: [{ type: 'collection.update', collectionId, defaultAuthorId: authorId } as EditOperation],
        label: authorId ? `Credit new ${pluralNoun} to an author` : `Credit new ${pluralNoun} to no one`
      };
    });
  };
  const elsewhere = defaultId && !isDefault && Object.hasOwn(authors, defaultId) ? authors[defaultId] : undefined;

  return (
    <div className="post-field-wide post-byline" data-entry-field="author">
      <Field
        label="Byline"
        controlId={inputId}
        error={error ?? heldNote ?? alreadyShown ?? undefined}
        hint={
          guest
            ? 'Write a name out for this post. The host credits the site’s authors.'
            : 'Credit one of the site’s authors to list this post on their page, or write a name out for this post only.'
        }
        action={
          credits.length > 0 && (
            <button
              type="button"
              className="link-btn byline-clear"
              disabled={disabled || !may(null)}
              onClick={() => {
                const drawn = credits;
                void change((now) => (asDrawn(now, drawn) ? null : BYLINE_MOVED), `Clear ${noun} byline`);
              }}
            >
              Clear byline
            </button>
          )
        }
      >
        <div className="byline">
          {credits.length > 0 && (
            <ol id={`${id}-credits`} className="byline-credits" aria-label="Credits">
              {credits.map((c, i) => {
                const name = nameOf(c);
                const profile = isProfileCredit(c);
                const author = profile && Object.hasOwn(authors, c.authorId) ? authors[c.authorId] : undefined;
                const missing = profile && !author;
                const linkTo = profileFor(c);
                // Two credits by one name (a name written out beside the author of that name, or two authors who share it)
                // are told apart when read: by the address of an author another shares their name with, else by kind.
                const twin = credits.some((o, j) => j !== i && creditKey(nameOf(o)) === creditKey(name));
                const said = missing
                  ? 'the missing author'
                  : author && twinOf(author)
                    ? authorLabel(author, shared)
                    : twin
                      ? `${name}, ${profile ? 'from the site’s authors' : 'written out'}`
                      : name;
                const earlier = movedCredit(credits, i, -1);
                const later = movedCredit(credits, i, 1);
                const without = withoutCredit(credits, i);
                const key = rowKeys[i];
                return (
                  <li key={key} data-credit={key} className={`byline-credit ${missing ? 'missing' : profile ? 'linked' : 'written'}`}>
                    {author ? (
                      <AuthorAvatar state={state} author={author} name={author.name} size="sm" />
                    ) : (
                      <CreditMark kind={missing ? 'missing' : 'written'} />
                    )}
                    {renaming && !profile && renaming.from === c.credit ? (
                      // The new name and, under it, why it was not saved: in the row it renames, however long the byline.
                      <span className="byline-rename">
                        <input
                          className="input"
                          aria-label={`Rename ${said}`}
                          aria-invalid={renaming.error ? true : undefined}
                          aria-describedby={renaming.error ? renameErrorId : renamingToLinked ? renameNoteId : undefined}
                          autoFocus
                          value={renaming.text}
                          disabled={disabled}
                          readOnly={busy}
                          onChange={(e) => setRenaming({ from: c.credit, text: e.target.value })}
                          onKeyDown={(e) => {
                            if (isImeComposing(e)) return;
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void rename(true);
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              e.stopPropagation();
                              setRenaming(null);
                              toRenameButton(c.credit);
                            }
                          }}
                          onBlur={() => void rename()}
                        />
                        {renaming.error ? (
                          <span id={renameErrorId} className="field-error" role="alert">
                            {renaming.error}
                          </span>
                        ) : (
                          renamingToLinked && (
                            // Allowed, as the list allows it: said first, as the list says it.
                            <span id={renameNoteId} className="field-hint">
                              {`“${renamingTo}” is credited in this byline already. Renamed to it, this stays a separate credit.`}
                            </span>
                          )
                        )}
                      </span>
                    ) : (
                      <span className="byline-name">
                        {/* The name, then a retired author's badge after it, as the directory and their profile show it. */}
                        <span className="byline-title">
                          <span className="byline-text">{name}</span>
                          {author?.retired && <span className="badge">Retired</span>}
                        </span>
                        {author ? (
                          (author.role || twinOf(author)) && (
                            <span className="byline-meta">
                              {author.role && <span className="byline-role">{author.role}</span>}
                              {/* Another of the site's authors shares the name: their address says which this is. */}
                              {twinOf(author) && (
                                <>
                                  {author.role && <span className="sr-only">, </span>}
                                  <code className="byline-address">{author.slug}</code>
                                </>
                              )}
                            </span>
                          )
                        ) : missing ? (
                          <span className="byline-meta warn">Not in the site’s authors, so the website leaves it out</span>
                        ) : (
                          <span className="byline-meta">This {noun} only</span>
                        )}
                        {/* Written out under the name of one of the site's authors: linked in place, it lists the post on their page. */}
                        {linkTo && (
                          <button
                            type="button"
                            className="link-btn byline-link"
                            aria-label={`Link ${said} to ${linkTo.name}’s author page`}
                            data-act="link"
                            disabled={disabled}
                            onClick={() => void link(c, linkTo)}
                          >
                            <Link2 aria-hidden="true" />
                            Link to author page
                          </button>
                        )}
                      </span>
                    )}
                    <span className="byline-actions">
                      {!profile && renaming?.from !== c.credit && (
                        <Tooltip label="Rename">
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Rename ${said}`}
                            data-rename={creditKey(c.credit)}
                            data-act="rename"
                            disabled={disabled}
                            onClick={() => setRenaming({ from: c.credit, text: c.credit })}
                          >
                            <Pencil aria-hidden="true" />
                          </button>
                        </Tooltip>
                      )}
                      {credits.length > 1 && (
                        <>
                          <Tooltip label="Move earlier">
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label={`Move ${said} earlier`}
                              data-act="earlier"
                              disabled={disabled || !earlier || !may(earlier)}
                              onClick={() => void move(c, -1, key)}
                            >
                              <ArrowUp aria-hidden="true" />
                            </button>
                          </Tooltip>
                          <Tooltip label="Move later">
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label={`Move ${said} later`}
                              data-act="later"
                              disabled={disabled || !later || !may(later)}
                              onClick={() => void move(c, 1, key)}
                            >
                              <ArrowDown aria-hidden="true" />
                            </button>
                          </Tooltip>
                        </>
                      )}
                      <Tooltip label="Remove">
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Remove ${said} from the byline`}
                          data-act="remove"
                          disabled={disabled || !may(without)}
                          onClick={() => void remove(c, i)}
                        >
                          <X aria-hidden="true" />
                        </button>
                      </Tooltip>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          <div className="byline-add">
            <input
              ref={input}
              id={inputId}
              className="input"
              type="text"
              role="combobox"
              aria-expanded={shown}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={shown && at >= 0 ? optionId(at) : undefined}
              aria-describedby={`${inputId}-note`}
              aria-busy={busy || undefined}
              // Marked while it holds a name not chosen yet, focus elsewhere (the writer counts it as not saved), or one the
              // byline refused or holds already: not for a move or a default the byline gave up, which this field is not.
              aria-invalid={held || (refusedName && !!typed) || !!alreadyShown || undefined}
              placeholder={credits.length ? 'Add a co-author' : guest ? 'Who wrote it' : 'Choose or type a name'}
              autoComplete="off"
              spellCheck={false}
              value={query}
              disabled={disabled}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
                setStepped(false);
                setOpen(true);
                setError(null);
                setRefusedName(false);
              }}
              onFocus={() => {
                setFocused(true);
                setOpen(true);
              }}
              onClick={() => setOpen(true)}
              onBlur={() => {
                setFocused(false);
                setOpen(false);
              }}
              onKeyDown={keys}
            />
            <ul id={listId} role="listbox" aria-label="Who to credit" className="byline-options" hidden={!shown}>
              {shown &&
                options.map((o, i) => (
                  <li
                    key={o.kind === 'author' ? o.authorId : `${o.kind}:${o.text}`}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === at}
                    className={`byline-option ${o.kind}${i === at ? ' active' : ''}${
                      // The ways to credit what was typed come after the people, set off from them.
                      o.kind !== 'author' && i > 0 && options[i - 1].kind === 'author' ? ' after-people' : ''
                    }`}
                    // A press never takes focus from the field, so the list stays as it is until the choice is made.
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => {
                      if (i === at) return;
                      setStepped(true);
                      setActive(i);
                    }}
                    onClick={() => void pick(o)}
                  >
                    {o.kind === 'author' ? (
                      <>
                        <AuthorAvatar state={state} author={authors[o.authorId]} name={o.name} size="sm" />
                        <span className="byline-option-text">
                          <span className="byline-option-name">{o.name}</span>
                          {(o.detail || o.address) && (
                            <span className="byline-option-detail">
                              {o.detail}
                              {o.address && (
                                <>
                                  {o.detail && <span className="sr-only">, </span>}
                                  <code className="byline-address">{o.address}</code>
                                </>
                              )}
                            </span>
                          )}
                          {o.separate && <span className="byline-option-note">Adds a separate credit</span>}
                        </span>
                      </>
                    ) : o.kind === 'written' ? (
                      <>
                        <CreditMark kind="written" />
                        <span className="byline-option-text">
                          <span className="byline-option-name">
                            Credit “{o.text}” on this {noun} only
                          </span>
                          {o.separate && <span className="byline-option-note">Adds a separate credit</span>}
                        </span>
                      </>
                    ) : (
                      <>
                        <CreditMark kind="new" />
                        <span className="byline-option-text">
                          <span className="byline-option-name">Add “{o.text}” to the site’s authors</span>
                          {o.namesake ? (
                            <span className="byline-option-note">Adds another author by this name</span>
                          ) : (
                            o.separate && <span className="byline-option-note">Adds a separate credit</span>
                          )}
                        </span>
                      </>
                    )}
                  </li>
                ))}
            </ul>
          </div>
        </div>
      </Field>
      {!guest && eligible.length > 0 && (
        <div className="byline-default">
          <SwitchRow
            checked={isDefault}
            disabled={disabled}
            label="Use for new posts in this collection"
            hint={
              isDefault && authors[defaultId!]
                ? `New ${pluralNoun} in ${collection.settings.name} are credited to ${authorLabel(authors[defaultId!], shared)}.`
                : // Off: what turning it on does, not a fact about new posts yet.
                  eligible.length === 1
                  ? `Turn on to credit ${authorLabel(authors[eligible[0].authorId], shared)} on new ${pluralNoun} in ${collection.settings.name}.`
                  : `Turn on to credit the author chosen below on new ${pluralNoun} in ${collection.settings.name}.`
            }
            onChange={(on) => void setDefault(on ? (chosenDefault ?? null) : null)}
          />
          {eligible.length > 1 && (
            <select
              className="select"
              aria-label={`Author for new ${pluralNoun}`}
              value={chosenDefault}
              disabled={disabled}
              onChange={(e) => (isDefault ? void setDefault(e.target.value) : setDefaultPick(e.target.value))}
            >
              {eligible.map((c) => (
                <option key={c.authorId} value={c.authorId}>
                  {authorLabel(authors[c.authorId], shared)}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {!guest && elsewhere && (
        <p className="field-hint byline-default-note">
          {elsewhere.retired
            ? `${authorLabel(elsewhere, shared)}, the author for new ${pluralNoun} in ${collection.settings.name}, has retired, so new ${pluralNoun} are credited to no one.`
            : `New ${pluralNoun} in ${collection.settings.name} are credited to ${authorLabel(elsewhere, shared)}.`}{' '}
          <button type="button" className="link-btn" disabled={disabled} onClick={() => void setDefault(null)}>
            {elsewhere.retired ? 'Clear' : 'Credit them to no one'}
          </button>
        </p>
      )}
      <span className="sr-only" role="status">
        {moved}
      </span>
    </div>
  );
}
