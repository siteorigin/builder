import './PostByline.css';
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Pencil, X } from 'lucide-react';
import { creditKey, creditTextProblem, HOST_AUTHOR_CREDITS, isProfileCredit, newAuthorId, projectAuthors } from '@shared/authors';
import type { EditOperation } from '@shared/ops';
import type { Collection, EntryAuthorCredit, EntryDoc, ProjectState } from '@shared/types';
import { isImeComposing } from '../lib/ime';
import { trackApply } from '../lib/pending';
import {
  addCreditProblem,
  creditsOf,
  guestMayCredit,
  movedCredit,
  offeredAuthors,
  renamedCredit,
  sameCredit,
  withCredit,
  withoutCredit
} from '../lib/bylines';
import { getState, shownAt } from '../store';
import { Field, SwitchRow } from '../components/ui';
import { Tooltip } from '../components/Tooltip';

/** What the combobox offers for what is typed: an author of the directory, a name for this post alone, or a new author. */
type BylineOption =
  | { kind: 'author'; authorId: string; name: string; detail?: string }
  | { kind: 'written'; text: string }
  | { kind: 'create'; text: string };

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
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The name written out being renamed (`from`, as it was written), the text typed for it, and why it was not saved. */
  const [renaming, setRenaming] = useState<{ from: string; text: string; error?: string } | null>(null);
  /** Said to screen readers once a credit has moved. */
  const [moved, setMoved] = useState('');
  /** Which of several authors the byline credits new posts would go to, while new posts go to none of them. */
  const [defaultPick, setDefaultPick] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const busyNow = useRef(false);
  /** The name a rename on its way is renaming. */
  const renameSending = useRef<string | null>(null);
  const authors = projectAuthors(state);
  const credits = creditsOf(entry);
  const collectionId = collection.settings.id;
  const entryId = entry.id;
  const disabled = locked;

  const nameOf = (c: EntryAuthorCredit) =>
    isProfileCredit(c) ? (Object.hasOwn(authors, c.authorId) ? authors[c.authorId].name : c.authorId) : c.credit;

  /**
   * Send what `plan` makes of the project as it is now, at its revision, again from the newer copy if the project moved
   * on meanwhile; one change at a time. Whether it was saved; why not is said beside the field.
   */
  const commit = async (plan: (now: ProjectState) => { ops: EditOperation[]; label: string } | { problem: string } | null) => {
    if (locked || busyNow.current) return false;
    busyNow.current = true;
    setBusy(true);
    setError(null);
    const opening = getState().snapshot?.workspaceKey;
    const until = performance.now() + STALE_FOR_MS;
    /** Why the byline itself gave the change up, as opposed to a write the project refused (followed where it is sent). */
    let own: string | null = null;
    const fail = (message: string, byline = true) => {
      setError(message);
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
  const credited = new Set(credits.filter(isProfileCredit).map((c) => c.authorId));
  const offered = guest ? [] : offeredAuthors(state).filter((a) => !credited.has(a.id));
  const sameName = new Map<string, number>();
  for (const a of offered) sameName.set(a.name.toLowerCase(), (sameName.get(a.name.toLowerCase()) ?? 0) + 1);
  const options: BylineOption[] = offered
    .filter((a) => !needle || a.name.toLowerCase().includes(needle) || a.slug.toLowerCase().includes(needle))
    .map((a) => ({
      kind: 'author' as const,
      authorId: a.id,
      name: a.name,
      // Two authors with one name are told apart by their address.
      detail: (sameName.get(a.name.toLowerCase()) ?? 0) > 1 ? a.slug : a.role
    }));
  if (typed) {
    // An author offered above by that very name is the one meant; otherwise a new author may take it.
    const exact = options.some((o) => o.kind === 'author' && o.name.toLowerCase() === needle);
    options.push({ kind: 'written', text: typed });
    if (!guest && !exact) options.push({ kind: 'create', text: typed });
  }
  const at = Math.min(active, Math.max(0, options.length - 1));
  const shown = open && !disabled && options.length > 0;
  const optionId = (i: number) => `${id}-o${i}`;
  // The active choice kept in view as the keyboard moves through a long list.
  useEffect(() => {
    if (shown) document.getElementById(optionId(at))?.scrollIntoView({ block: 'nearest' });
  }, [shown, at]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = async (o: BylineOption) => {
    if (busyNow.current) return;
    const queryAt = query;
    if (o.kind !== 'author') {
      const problem = creditTextProblem(o.text);
      if (problem) return setError(problem);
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
    }
  };

  const keys = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return setOpen(true);
      const last = options.length - 1;
      if (last < 0) return;
      setActive(e.key === 'ArrowDown' ? (at >= last ? 0 : at + 1) : at <= 0 ? last : at - 1);
    } else if (e.key === 'Enter') {
      if (!shown || e.repeat) return;
      e.preventDefault();
      void pick(options[at]);
    } else if (e.key === 'Escape' && (open || query)) {
      e.preventDefault();
      e.stopPropagation();
      if (open) setOpen(false);
      else setQuery('');
    }
  };

  /** Whether a guest may make `next` of the byline as drawn: the host may make any. */
  const may = (next: EntryAuthorCredit[] | null) => !guest || guestMayCredit(credits, next);

  const move = async (credit: EntryAuthorCredit, by: -1 | 1) => {
    const name = nameOf(credit);
    let place = 0;
    let of = 0;
    const ok = await change((now) => {
      const i = placeOf(now, credit);
      if (i < 0) return GONE;
      place = i + by + 1;
      of = now.length;
      return movedCredit(now, i, by) ?? GONE;
    }, `Change ${noun} byline`);
    if (ok) setMoved(`${name} moved to place ${place} of ${of}.`);
  };

  const remove = (credit: EntryAuthorCredit) =>
    change((now) => {
      const i = placeOf(now, credit);
      return i < 0 ? GONE : withoutCredit(now, i);
    }, `Change ${noun} byline`);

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
        setError(`“${from}” changed elsewhere while it was renamed, so “${t}” was not saved.`);
      } else setRenaming((r) => (r && r.from === from ? { ...r, error: 'The new name was not saved.' } : r));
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
        error={error ?? undefined}
        hint={
          guest
            ? 'Write a name out for this post. The host credits the site’s authors.'
            : 'Choose one of the site’s authors, add a new one, or write a name out for this post only.'
        }
      >
        <div className="byline">
          {credits.length > 0 && (
            <ol id={`${id}-credits`} className="byline-credits" aria-label="Credits">
              {credits.map((c, i) => {
                const name = nameOf(c);
                const profile = isProfileCredit(c);
                const author = profile && Object.hasOwn(authors, c.authorId) ? authors[c.authorId] : undefined;
                const earlier = movedCredit(credits, i, -1);
                const later = movedCredit(credits, i, 1);
                const without = withoutCredit(credits, i);
                return (
                  <li key={profile ? `a:${c.authorId}` : `w:${i}:${c.credit}`} className="byline-credit">
                    {renaming && !profile && renaming.from === c.credit ? (
                      <input
                        className="input byline-rename"
                        aria-label={`Rename ${name}`}
                        aria-invalid={renaming.error ? true : undefined}
                        aria-describedby={renaming.error ? renameErrorId : undefined}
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
                    ) : (
                      <span className="byline-name">
                        <span className="byline-text">{name}</span>
                        {profile ? (
                          author ? (
                            author.retired && <span className="badge">Retired</span>
                          ) : (
                            <span className="badge amber">Not in the author directory</span>
                          )
                        ) : (
                          <span className="byline-kind">This post only</span>
                        )}
                      </span>
                    )}
                    <span className="byline-actions">
                      {!profile && renaming?.from !== c.credit && (
                        <Tooltip label="Rename">
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Rename ${name}`}
                            data-rename={creditKey(c.credit)}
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
                              aria-label={`Move ${name} earlier`}
                              disabled={disabled || !earlier || !may(earlier)}
                              onClick={() => void move(c, -1)}
                            >
                              <ArrowUp aria-hidden="true" />
                            </button>
                          </Tooltip>
                          <Tooltip label="Move later">
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label={`Move ${name} later`}
                              disabled={disabled || !later || !may(later)}
                              onClick={() => void move(c, 1)}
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
                          aria-label={`Remove ${name} from the byline`}
                          disabled={disabled || !may(without)}
                          onClick={() => void remove(c)}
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
          {renaming?.error && (
            <p id={renameErrorId} className="field-error" role="alert">
              {renaming.error}
            </p>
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
              aria-activedescendant={shown ? optionId(at) : undefined}
              aria-describedby={`${inputId}-note`}
              aria-busy={busy || undefined}
              placeholder={credits.length ? 'Add a co-author' : guest ? 'Who wrote it' : 'Choose or type a name'}
              autoComplete="off"
              spellCheck={false}
              value={query}
              disabled={disabled}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
                setOpen(true);
                setError(null);
              }}
              onFocus={() => setOpen(true)}
              onClick={() => setOpen(true)}
              onBlur={() => setOpen(false)}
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
                    className={`byline-option${i === at ? ' active' : ''}`}
                    // A press never takes focus from the field, so the list stays as it is until the choice is made.
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => i !== at && setActive(i)}
                    onClick={() => void pick(o)}
                  >
                    {o.kind === 'author' ? (
                      <>
                        <span className="byline-option-name">{o.name}</span>
                        {o.detail && <span className="byline-option-detail">{o.detail}</span>}
                      </>
                    ) : o.kind === 'written' ? (
                      <span className="byline-option-name">
                        Credit “{o.text}” on this {noun} only
                      </span>
                    ) : (
                      <span className="byline-option-name">Add “{o.text}” to the site’s authors</span>
                    )}
                  </li>
                ))}
            </ul>
          </div>
          {credits.length > 0 && (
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
          )}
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
                ? `New ${pluralNoun} in ${collection.settings.name} are credited to ${authors[defaultId!].name}.`
                : undefined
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
                  {authors[c.authorId].name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {!guest && elsewhere && (
        <p className="field-hint byline-default-note">
          {elsewhere.retired
            ? `${elsewhere.name}, the author for new ${pluralNoun} in ${collection.settings.name}, has retired, so new ${pluralNoun} are credited to no one.`
            : `New ${pluralNoun} in ${collection.settings.name} are credited to ${elsewhere.name}.`}{' '}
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
