/**
 * The one action a Help section can offer (#5812): a button that goes where the section is about, labelled by Studio,
 * never by the article. While something that lasts stands in the way (a live session's guest, a project open read-only,
 * View as), the button is left out and a note says why, so nothing is shown that can't be used. A refusal of the
 * moment (an import being read, an entry that couldn't be saved, another dialog) is said under the button as it is
 * pressed, and the place offering it stays as it was.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { HelpDestination } from '@shared/help-docs/destinations';
import { useI18n } from '../lib/i18n';
import {
  destinationBlocked,
  followDestination,
  type DestinationBlock,
  type DestinationContext,
  type DestinationSurface
} from '../lib/help-destinations';
import { useStore } from '../store';

const LABEL = {
  'import.wordpress': 'action.import.wordpress',
  'welcome.wordpress': 'action.welcome.wordpress',
  'history.versions': 'action.history.versions'
} as const satisfies Record<HelpDestination, string>;

const SAID = {
  host: 'blocked.host',
  readOnly: 'blocked.readOnly',
  viewAs: 'blocked.viewAs',
  busy: 'blocked.busy',
  unsaved: 'blocked.unsaved',
  dialog: 'blocked.dialog'
} as const satisfies Record<Exclude<DestinationBlock, 'gone'>, string>;

/** Under an answer (#5815) there is no Help to close first: the notes that say to say only what to do. */
const SAID_UNDER_ANSWER = {
  ...SAID,
  busy: 'answer.blocked.busy',
  unsaved: 'answer.blocked.unsaved'
} as const satisfies Record<Exclude<DestinationBlock, 'gone'>, string>;

export function DestinationAction({
  destination,
  surface,
  context,
  from = 'help',
  ...words
}: {
  destination: HelpDestination;
  surface: DestinationSurface;
  /** What it is followed from, as it is pressed. */
  context: () => DestinationContext;
  /** Where it is offered: in a Help section (the default), or under an answer that cites one (#5815). */
  from?: 'help' | 'answer';
  /** The editor's language, under words that aren't in it (an article still in English). */
  lang?: string;
  dir?: string;
}) {
  const { t } = useI18n('help');
  const notes = from === 'answer' ? SAID_UNDER_ANSWER : SAID;
  const id = useId();
  const lasting = useStore((s) => destinationBlocked(destination, surface, s));
  const [said, setSaid] = useState<Exclude<DestinationBlock, 'gone'> | null>(null);
  // Pressed while it is still being followed (an entry saving), it is followed once.
  const pending = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  // The button had focus as something lasting took its place (the project became read-only): the note takes it, so
  // focus stays where the person was and the reason is read out.
  const focused = useRef(false);
  const note = useRef<HTMLParagraphElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // Read as the button is about to go, before it leaves the page: a focused element removed from it blurs first.
  if (lasting && button.current && typeof document !== 'undefined' && document.activeElement === button.current) focused.current = true;
  useEffect(() => {
    if (!lasting || !focused.current) return;
    focused.current = false;
    note.current?.focus();
  }, [lasting]);
  // Gone for good, it says nothing: a section of a project another computer hosts says whose it is.
  if (lasting === 'gone') return null;
  if (lasting) {
    return (
      <p {...words} ref={note} className="help-action-note" data-help-action={destination} tabIndex={-1} role="status">
        {t(notes[lasting])}
      </p>
    );
  }
  const follow = async () => {
    if (pending.current) return;
    pending.current = true;
    setSaid(null);
    try {
      const why = await followDestination(destination, context());
      if (live.current && why && why !== 'gone') setSaid(why);
    } finally {
      pending.current = false;
    }
  };
  return (
    <div {...words} className="help-action" data-help-action={destination}>
      <button type="button" className="btn btn-sm" aria-describedby={said ? id : undefined} ref={button} onClick={() => void follow()}>
        {t(LABEL[destination])}
        <ArrowRight className="help-action-arrow" aria-hidden="true" />
      </button>
      <p className="help-action-note" id={id} role="status">
        {said ? t(notes[said]) : null}
      </p>
    </div>
  );
}
