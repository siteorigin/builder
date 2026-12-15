import type { ElementRef, ProjectState } from '@shared/types';
import { useStore } from '../../store';
import { contentJumpsOffered, entryTitle, openEntryFrom } from '../../lib/collection-jumps';
import { feedAt } from '../../lib/entry-source';
import { EntrySourceNote } from '../CollectionListControls';
import { ComputedRows, rowMeta } from '../prop-editors/computed-list';
import { LEVEL, Section } from './chrome';

/**
 * Where the words and pictures of a selected part of a post feed are changed (#6428): the one entry it shows, or, for
 * a part that stands for the same part of every card, each entry the section lists, by name, a way to it in Content's
 * writer. Nothing for a part that shows no entry (feedAt).
 */
export function FeedEntriesSection({ state, selection, styled }: { state: ProjectState; selection: ElementRef; styled?: boolean }) {
  const sample = useStore((s) => (s.templateMode && !s.templateMode.archive ? s.templateMode.entryId : null));
  const offered = useStore(contentJumpsOffered);
  const feed = feedAt(state, selection, sample);
  if (!feed) return null;
  if (feed.one)
    return (
      <Section title="Entry" id="part-entry" level={LEVEL}>
        <EntrySourceNote state={state} selection={selection} />
      </Section>
    );
  const { name } = feed.entries[0].collection.settings;
  const source = `This section shows entries from ${name}. Words and pictures are changed in each entry.${styled ? ' A style set here is shared by every entry that shows this part.' : ''}`;
  return (
    <Section title="Entries" id="part-entry" level={LEVEL}>
      {offered ? (
        <ComputedRows
          label="Shown in this section"
          rows={feed.entries.map((at) => ({
            id: at.entry.id,
            title: entryTitle(at),
            meta: rowMeta(at.date, at.byline),
            open: () => void openEntryFrom(at, { section: selection })
          }))}
          source={source}
          opens="Select one to open it in Content."
          rule=""
          empty={{ text: '' }}
        />
      ) : (
        <p className="muted insp-note">{source}</p>
      )}
    </Section>
  );
}
