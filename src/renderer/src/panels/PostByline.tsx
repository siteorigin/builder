import './PostByline.css';
import { useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Pencil, X } from 'lucide-react';
import { creditKey, creditTextProblem, isProfileCredit, newAuthorId, projectAuthors } from '@shared/authors';
import type { EditOperation } from '@shared/ops';
import type { Collection, EntryAuthorCredit, EntryDoc, ProjectState } from '@shared/types';
import { isImeComposing } from '../lib/ime';
import {
  addCreditProblem,
  creditsOf,
  guestMayCredit,
  movedCredit,
  offeredAuthors,
  renamedCredit,
  withCredit,
  withoutCredit
} from '../lib/bylines';
import { getState } from '../store';
import { Field, SwitchRow } from '../components/ui';

/** What the combobox offers for what is typed: an author of the directory, a name for this post alone, or a new author. */
type BylineOption =
  | { kind: 'author'; authorId: string; name: string; detail?: string }
  | { kind: 'written'; text: string }
  | { kind: 'create'; text: string };

/**
 * A post's byline (#4331): its credits in order, each an author of the site's directory or a name written out for this
 * post alone, with one combobox to add another (an author, a new author, or a name), and each credit moved, renamed
 * (a name written out) or taken away. A live session's guest writes names out, and never changes which of the
 * directory's authors the post credits or their order (guestEntryChange); the directory itself is the host's.
 *
 * `send` saves a batch as the writer follows its saves, and says whether it was saved. `locked`: the post takes no
 * change here (read only, synced, paused, published while a guest writes it).
 */
export function PostByline({
  state,
  collection,
  entry,
  noun,
  pluralNoun,
  guest,
  locked,
  send
}: {
  state: ProjectState;
  collection: Collection;
  entry: EntryDoc;
  /** What one entry is called, in lowercase ("post"), and more than one ("posts"). */
  noun: string;
  pluralNoun: string;
  guest: boolean;
  locked: boolean;
  send: (ops: EditOperation[], label: string) => Promise<boolean>;
}) {
  const id = useId();
  const inputId = `${id}-input`;
  const listId = `${id}-list`;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The name written out being renamed, by its place in the byline, and the text typed for it. */
  const [renaming, setRenaming] = useState<{ index: number; text: string } | null>(null);
  /** Said to screen readers once a credit has moved. */
  const [moved, setMoved] = useState('');
  /** Which of several authors the byline credits new posts would go to, while new posts go to none of them. */
  const [defaultPick, setDefaultPick] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const authors = projectAuthors(state);
  const credits = creditsOf(entry);
  const collectionId = collection.settings.id;
  const entryId = entry.id;
  const disabled = locked || busy;

  const nameOf = (c: EntryAuthorCredit) =>
    isProfileCredit(c) ? (Object.hasOwn(authors, c.authorId) ? authors[c.authorId].name : c.authorId) : c.credit;

  /** The post's credits as the project has them now, which every change starts from: never a copy drawn a while ago. */
  const current = (): EntryAuthorCredit[] | null => {
    const now = getState().snapshot?.state.collections[collectionId]?.entries[entryId];
    return now ? creditsOf(now) : null;
  };

  /** Save `make` of the credits as they are now: refused here, said beside the field, when a guest may not make it. */
  const change = async (
    make: (now: EntryAuthorCredit[]) => EntryAuthorCredit[] | null | false,
    label: string,
    also: EditOperation[] = []
  ) => {
    const now = current();
    if (!now || disabled) return false;
    const next = make(now);
    if (next === false) return false;
    if (guest && !guestMayCredit(now, next)) {
      setError('Only the host can credit an author of the site’s directory, take one away or change their order.');
      return false;
    }
    setBusy(true);
    setError(null);
    try {
      const ok = await send([...also, { type: 'entry.update', collectionId, entryId, authors: next } as EditOperation], label);
      if (!ok) setError('The byline was not changed.');
      return ok;
    } finally {
      setBusy(false);
    }
  };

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
    // An author who still writes by that very name is offered above; a retired one may share a new author's name.
    const exact = offeredAuthors(state).some((a) => a.name.toLowerCase() === needle);
    options.push({ kind: 'written', text: typed });
    if (!guest && !exact) options.push({ kind: 'create', text: typed });
  }
  const at = Math.min(active, Math.max(0, options.length - 1));
  const shown = open && !disabled && options.length > 0;
  const optionId = (i: number) => `${id}-o${i}`;

  const pick = async (o: BylineOption) => {
    if (o.kind !== 'author') {
      const problem = creditTextProblem(o.text);
      if (problem) return setError(problem);
    }
    // A new author and their credit go in one change: one Undo takes both back.
    const made = o.kind === 'create' ? newAuthorId() : null;
    const credit: EntryAuthorCredit =
      o.kind === 'author' ? { authorId: o.authorId } : o.kind === 'create' && made ? { authorId: made } : { credit: o.text };
    const also: EditOperation[] = made ? [{ type: 'author.create', authorId: made, name: o.text } as EditOperation] : [];
    const refused = (now: EntryAuthorCredit[]) => addCreditProblem(now, credit, authors);
    const before = current();
    const problem = before && refused(before);
    if (problem) return setError(problem);
    const ok = await change(
      (now) => withCredit(now, credit) ?? false,
      o.kind === 'create' ? `Add ${o.text} to the site’s authors` : `Change ${noun} byline`,
      also
    );
    if (ok) {
      setQuery('');
      setActive(0);
      input.current?.focus({ preventScroll: true });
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

  const move = async (index: number, by: -1 | 1) => {
    const name = nameOf(credits[index]);
    const ok = await change((now) => movedCredit(now, index, by) ?? false, `Change ${noun} byline`);
    if (ok) setMoved(`${name} moved to place ${index + by + 1} of ${credits.length}.`);
  };

  const rename = async () => {
    if (!renaming) return;
    const { index, text } = renaming;
    const t = text.replace(/\s+/g, ' ').trim();
    const problem = t ? creditTextProblem(t) : 'A credit needs a name.';
    if (problem) return setError(problem);
    const was = credits[index];
    if (was && !isProfileCredit(was) && credits.some((c, i) => i !== index && !isProfileCredit(c) && creditKey(c.credit) === creditKey(t)))
      return setError(`“${t}” is already in the byline.`);
    setRenaming(null);
    await change((now) => renamedCredit(now, index, t) ?? false, `Change ${noun} byline`);
  };

  // The collection's default for new posts: one of the directory's authors this byline credits, who still writes.
  const defaultId = collection.settings.defaultAuthorId;
  const eligible = credits.filter(isProfileCredit).filter((c) => Object.hasOwn(authors, c.authorId) && !authors[c.authorId].retired);
  const isDefault = !!defaultId && eligible.some((c) => c.authorId === defaultId);
  const chosenDefault = isDefault ? defaultId : (eligible.find((c) => c.authorId === defaultPick) ?? eligible[0])?.authorId;
  const setDefault = async (authorId: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const ok = await send(
        [{ type: 'collection.update', collectionId, defaultAuthorId: authorId } as EditOperation],
        authorId ? 'Credit new posts to an author' : 'Credit new posts to no one'
      );
      if (!ok) setError('Who new posts are credited to was not changed.');
    } finally {
      setBusy(false);
    }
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
            <ol className="byline-credits" aria-label="Credits">
              {credits.map((c, i) => {
                const name = nameOf(c);
                const profile = isProfileCredit(c);
                const author = profile && Object.hasOwn(authors, c.authorId) ? authors[c.authorId] : undefined;
                const earlier = movedCredit(credits, i, -1);
                const later = movedCredit(credits, i, 1);
                const without = withoutCredit(credits, i);
                return (
                  <li key={profile ? `a:${c.authorId}` : `w:${i}:${c.credit}`} className="byline-credit">
                    {renaming?.index === i ? (
                      <input
                        className="input byline-rename"
                        aria-label={`Rename ${name}`}
                        autoFocus
                        value={renaming.text}
                        disabled={disabled}
                        onChange={(e) => setRenaming({ index: i, text: e.target.value })}
                        onKeyDown={(e) => {
                          if (isImeComposing(e)) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void rename();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setRenaming(null);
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
                      {!profile && renaming?.index !== i && (
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Rename ${name}`}
                          title="Rename"
                          disabled={disabled}
                          onClick={() => setRenaming({ index: i, text: name })}
                        >
                          <Pencil aria-hidden="true" />
                        </button>
                      )}
                      {credits.length > 1 && (
                        <>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Move ${name} earlier`}
                            title="Move earlier"
                            disabled={disabled || !earlier || !may(earlier)}
                            onClick={() => void move(i, -1)}
                          >
                            <ArrowUp aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Move ${name} later`}
                            title="Move later"
                            disabled={disabled || !later || !may(later)}
                            onClick={() => void move(i, 1)}
                          >
                            <ArrowDown aria-hidden="true" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Remove ${name} from the byline`}
                        title="Remove"
                        disabled={disabled || !may(without)}
                        onClick={() => void change((now) => withoutCredit(now, i), `Change ${noun} byline`)}
                      >
                        <X aria-hidden="true" />
                      </button>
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
              aria-activedescendant={shown ? optionId(at) : undefined}
              aria-describedby={`${inputId}-note`}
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
              onClick={() => void change(() => null, `Clear ${noun} byline`)}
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
