import { useId } from 'react';
import { ChevronRight, CircleCheck } from 'lucide-react';
import type { ExportNote } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { websiteTrees } from '@pipeline/validate';
import { destinationLabel, noteState } from '../lib/destinations';
import { openEditorDestination } from '../lib/open-destination';

/** What a note says once what it describes was put right afterwards: the website needs exporting or publishing again. */
function fixedSince(note: ExportNote, state: 'fixed' | 'gone', by: 'export' | 'publish'): string {
  const since = by === 'export' ? 'this export' : 'this publish';
  const again = (to: string) => (by === 'export' ? `Export again ${to}` : `Publish again ${to}`);
  const update = by === 'export' ? 'to update the files.' : 'to update the live site.';
  const dest = note.destination;
  if (dest?.kind === 'site' && dest.field === 'search')
    return state === 'gone'
      ? `Site search is no longer on the website. ${again(update)}`
      : `Site search set up since ${since}. ${again('so visitors can search.')}`;
  if (dest?.kind === 'site' && dest.field === 'redirects')
    return `${dest.from === undefined ? 'The rule fits' : 'The old address is answered'} since ${since}. ${again(update)}`;
  if (dest?.kind === 'site')
    return `Public URL set since ${since}. ${by === 'export' ? 'Export again to publish with the new address.' : 'Publish again to use the new address.'}`;
  if (state === 'gone') return `This form is no longer on the website. ${again(update)}`;
  if (dest?.kind === 'form' && dest.setting === 'formName') return `The form name is no longer shared. ${again(update)}`;
  return `Connected since ${since}. ${again('so visitors can send it.')}`;
}

/**
 * One note about a website export or publish. A note about something the author can fix leads to it while it still
 * holds, and once it is fixed says that the website needs exporting or publishing again: what went out never changes.
 */
export function ExportNoteLine({
  note,
  project,
  forms,
  trees,
  disabled,
  by = 'export',
  onLeave
}: {
  note: ExportNote;
  project: ProjectState | undefined;
  forms: ExportNote[];
  trees: ReturnType<typeof websiteTrees>;
  disabled: boolean;
  by?: 'export' | 'publish';
  /** Called before its button takes the author away from the dialog. */ onLeave?: () => void;
}) {
  const lineId = useId();
  const now = project ? noteState(project, note, forms, trees) : null;
  return (
    <p className="export-note-line">
      <span id={lineId}>{note.message}</span>
      {now === 'open' && note.destination && (
        <>
          {' '}
          <button
            type="button"
            className="link-btn export-note-go"
            disabled={disabled}
            aria-describedby={lineId}
            onClick={() => {
              onLeave?.();
              openEditorDestination(note.destination!);
            }}
          >
            {destinationLabel(note.destination)}
            <ChevronRight size={13} aria-hidden />
          </button>
        </>
      )}
      {(now === 'fixed' || now === 'gone') && (
        <span className="export-note-since">
          <CircleCheck aria-hidden /> {fixedSince(note, now, by)}
        </span>
      )}
    </p>
  );
}
