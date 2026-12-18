import { Library } from 'lucide-react';
import type { ElementRef, ProjectState } from '@shared/types';
import { isReadOnlyCollection } from '@shared/content';
import type { MenuItem } from '../../components/ui';
import { entryJumpLabel, entryTitle, openEntryFrom } from '../../lib/collection-jumps';
import { jumpSection, shownFieldOf, type EntryAt, type FeedAt } from '../../lib/entry-source';
import { rowMeta } from '../prop-editors/computed-list';

/**
 * The canvas menu's way from a part of a post feed to what it shows (#6428): Edit ‹entry› when that is one entry, or
 * one command that lists the section's entries by name (`followOn` opens them where the menu was). Content's Back
 * selects the part again.
 */
export function feedEntryItems(
  state: ProjectState,
  ref: ElementRef,
  feed: FeedAt,
  followOn: (items: MenuItem[], label: string) => void,
  /** The entry a collection's layout is shown on. */
  sample: string | null = null
): MenuItem[] {
  const verb = (at: EntryAt) => (isReadOnlyCollection(at.collection) ? 'View' : 'Edit');
  const { one } = feed;
  if (one) {
    // A part that shows one field of it (its picture, its excerpt) opens the writer at that field (#6933).
    const field = shownFieldOf(state, ref, one, sample);
    return [
      {
        label: entryJumpLabel(one, field),
        icon: <Library />,
        onSelect: () => void openEntryFrom(one, { section: jumpSection(state, ref), item: ref }, field)
      }
    ];
  }
  const [first] = feed.entries;
  const { name } = first.collection.settings;
  const entries: MenuItem[] = [
    { heading: `Shown from ${name}` },
    ...feed.entries.map((at) => ({
      // Two entries can have one title.
      id: at.entry.id,
      label: entryTitle(at),
      description: rowMeta(at.date, at.byline),
      icon: <Library />,
      onSelect: () => void openEntryFrom(at, { section: ref })
    }))
  ];
  return [
    {
      label: `${verb(first)} an entry in ${name}…`,
      icon: <Library />,
      // Once this menu has closed, as Move within does.
      onSelect: () => setTimeout(() => followOn(entries, `Entries from ${name}`), 0)
    }
  ];
}
