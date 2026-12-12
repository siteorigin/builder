import { useEffect, useId, useRef } from 'react';
import type { Collection } from '@shared/types';
import { collectionKind } from '@shared/collections';
import { entryNounLower } from '@shared/content';
import { usePanelAway } from '../lib/hideable';
import { isImeComposing } from '../lib/ime';
import { MAX_POST_TITLE } from '../lib/posts';
import { createNewEntry, moveNewEntry, noteNewEntryFormShown, setNewEntryTitle, type NewEntryDraft } from '../lib/new-entry';

/** The last New whose form took focus: a form shown again only because it moved (its list gone) never takes it. */
let focusedAsk = 0;

/**
 * The new entry's title, sent with Create draft or Enter (lib/new-entry): in the sidebar under its head, or in the main
 * list under its New. `target` is the collection it makes in; `shown` the one its list shows, named in the heading when
 * they differ. Escape and Cancel put it away (`onCancel`, which says where focus goes), never while it is on its way.
 */
export function NewEntryForm({
  draft,
  target,
  shown,
  canDraft,
  place,
  id,
  onCancel
}: {
  draft: NewEntryDraft;
  target: Collection | undefined;
  shown: Collection | undefined;
  canDraft: boolean;
  place: 'sidebar' | 'list';
  id?: string;
  onCancel: () => void;
}) {
  const uid = useId();
  const box = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Focused, and brought into view, each time a New asks for it, in the place it was asked for: a form shown only because
  // that place is gone (the sidebar's, for a list's) never takes focus.
  useEffect(() => {
    if (focusedAsk >= draft.seq || draft.at !== place) return;
    const raf = requestAnimationFrame(() => {
      focusedAsk = draft.seq;
      box.current?.scrollIntoView({ block: 'nearest' });
      input.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [draft.seq, draft.at, place]);
  // Create draft is the one filled action while the form shows (the writer's and the toolbar's step back). Only while it
  // is in sight: the sidebar keeps an unfinished form, title and all, while another view or workspace has put it away,
  // or focus writing has put the sidebar out of sight around the writer, and the primary goes back to the writer's and
  // the toolbar's the moment it is out of sight, and to the form again when it shows.
  const away = usePanelAway();
  useEffect(() => (away ? undefined : noteNewEntryFormShown()), [away]);
  const noun = entryNounLower(target);
  const busy = draft.busy;
  const list = place === 'list';
  return (
    <form
      ref={box}
      id={id}
      className={list ? 'entry-list-add' : 'posts-add-form'}
      aria-labelledby={`${uid}-heading`}
      onSubmit={(e) => {
        e.preventDefault();
        // Held while a guest's editing is paused: what was typed stays for when it resumes.
        if (canDraft) void createNewEntry();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !isImeComposing(e)) (e.stopPropagation(), !busy && onCancel());
      }}
    >
      <div className={list ? 'entry-list-add-heading' : 'posts-add-heading'} id={`${uid}-heading`}>
        {target && shown && target !== shown ? `New ${noun} in ${target.settings.name}` : `New ${noun}`}
      </div>
      <input
        ref={input}
        className={list ? 'input' : 'input inline-edit'}
        placeholder={collectionKind(target?.settings) === 'editorial' ? 'Title' : 'Name or title'}
        aria-label={`New ${noun} title`}
        maxLength={MAX_POST_TITLE}
        value={draft.title}
        readOnly={busy}
        // Worked on here: it stays here, even once the place that asked for it shows again.
        onFocus={() => moveNewEntry(place)}
        onChange={(e) => setNewEntryTitle(e.target.value)}
      />
      <div className={list ? 'entry-list-add-actions' : 'posts-add-actions'}>
        <button type="submit" className={`btn btn-primary${list ? '' : ' btn-sm'}`} disabled={!draft.title.trim() || busy || !canDraft}>
          {busy ? 'Creating draft…' : 'Create draft'}
        </button>
        <button type="button" className={`btn btn-ghost${list ? '' : ' btn-sm'}`} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
