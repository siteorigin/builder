import { useId } from 'react';
import { ChevronRight, CircleCheck, TriangleAlert } from 'lucide-react';
import type { ExportNote } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { websiteTrees } from '@pipeline/validate';
import { destinationLabel, noteState } from '../lib/destinations';
import { openEditorDestination } from '../lib/open-destination';

/**
 * A note to read before the files go to anyone (#6865): what visitors to the exported website can't do (a form they
 * can't send, a search that can't answer, a shop with nothing in it) or who can open it. Said with its warning mark
 * before anything else worth checking, on every export it is true of.
 */
export function beforeSharing(note: ExportNote): boolean {
  const d = note.destination;
  return (
    !!note.beforeSharing ||
    d?.kind === 'form' ||
    (d?.kind === 'site' && d.field === 'search') ||
    (d?.kind === 'siteSection' && d.section === 'site-shopify')
  );
}

/**
 * A note as an export in Recent exports says it (#6865): a form's in its parts when its cause says what the form is not ("The
 * contact form on Contact is not connected to a form service."), else without its remedy when the message ends with it.
 */
function briefMessage(note: ExportNote): string {
  if (note.place && note.subject && note.cause?.startsWith('Not ')) {
    // What it is not, without what follows from it, which the full note above says: its warning mark says the rest.
    const cause = note.cause.replace(/, so .*$/, '.').replace(/\.?$/, '.');
    return `The ${note.subject} on ${note.place} is ${cause.charAt(0).toLowerCase()}${cause.slice(1)}`;
  }
  const remedy = note.remedy?.trim();
  const message = note.message.trim();
  return remedy && message.endsWith(remedy) && message.length > remedy.length ? message.slice(0, -remedy.length).trimEnd() : message;
}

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
  if (dest?.kind === 'siteSection' && dest.section === 'site-shopify')
    return state === 'gone'
      ? `The website no longer has a shop section. ${again(update)}`
      : `Shopify store connected since ${since}. ${again('so visitors see its products.')}`;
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
  warn,
  brief,
  repeat,
  onLeave
}: {
  note: ExportNote;
  project: ProjectState | undefined;
  forms: ExportNote[];
  trees: ReturnType<typeof websiteTrees>;
  disabled: boolean;
  by?: 'export' | 'publish';
  /** Drawn as a warning while what it describes still holds (beforeSharing). */
  warn?: boolean;
  /** What is wrong, without what to do about it, which its link leads to: in Recent exports, which keep a record. */
  brief?: boolean;
  /** Said already above it, about another export: its mark keeps the warning, its words step back. */
  repeat?: boolean;
  /** Called before its button takes the author away from the dialog. */ onLeave?: () => void;
}) {
  const lineId = useId();
  const now = project ? noteState(project, note, forms, trees) : null;
  const warned = warn && now === 'open';
  return (
    <p className={`export-note-line${warned ? ' warn' : ''}${repeat ? ' is-repeat' : ''}`}>
      {warned && <TriangleAlert aria-hidden />}
      <span id={lineId}>{brief ? briefMessage(note) : note.message}</span>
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
