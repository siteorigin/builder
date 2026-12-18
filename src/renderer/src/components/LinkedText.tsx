/**
 * Sentences the editor says with some of their words as buttons (#4052): a service a contact form's setup names, as a
 * link to its own site, and "Site details" in an Inspector note, as the way to the field the note is about. The words
 * stay plain text where the engine and the AI read them; only the Inspector turns them into buttons.
 */
import { Fragment, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import type { FormServiceLink } from '@shared/form-contract';
import { api, useStore } from '../store';
import { openSiteSettings, siteSettingsGroupShown } from '../lib/site-settings';

/** Words in a sentence to make a button of, and what the button does. */
export interface TextLink {
  words: string;
  /** Left out where it can't be followed: its words stay text, and the next link with the same words takes the next ones. */
  run?: () => void;
  /** Opens a page in the browser: marked as leaving the app. */
  external?: boolean;
}

/**
 * `text` with the first time each link's words occur made a button, in the order they occur; a second link with the
 * same words (two pages of one title) takes the next time they do. Words that aren't in the text, or that fall inside
 * another link's, stay as they are.
 */
export function LinkedText({ text, links }: { text: string; links: readonly TextLink[] }): ReactNode {
  const past = new Map<string, number>();
  const found = links
    .map((link) => {
      const at = text.indexOf(link.words, past.get(link.words));
      past.set(link.words, at < 0 ? text.length : at + link.words.length);
      return { link, at };
    })
    .filter((f) => f.at >= 0)
    .sort((a, b) => a.at - b.at);
  const parts: ReactNode[] = [];
  let from = 0;
  for (const { link, at } of found) {
    if (!link.run || at < from) continue;
    if (at > from) parts.push(text.slice(from, at));
    parts.push(
      <button
        key={`${at}:${link.words}`}
        type="button"
        className="link-btn linked-text"
        data-external-link={link.external || undefined}
        onClick={link.run}
      >
        {link.words}
        {link.external && <ExternalLink size={11} aria-hidden className="linked-text-out" />}
      </button>
    );
    from = at + link.words.length;
  }
  if (!parts.length) return text;
  if (from < text.length) parts.push(text.slice(from));
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>{p}</Fragment>
      ))}
    </>
  );
}

/** A form service's setup words, each service it names a link to its own site, opened in the browser. */
export function FormServiceText({ text, links }: { text: string; links: readonly FormServiceLink[] }): ReactNode {
  return (
    <LinkedText
      text={text}
      links={links.map(({ name, url }) => ({ words: name, external: true, run: () => void api.app.openExternal(url) }))}
    />
  );
}

/** The words a note names Site details by. */
const SITE_DETAILS = 'Site details';

/**
 * An Inspector note that names Site details, with those words a button that opens it at `control` (the first of a
 * list that shows): plain text where Site details can't be opened here, as for a guest or in Content mode.
 */
export function SiteDetailsNote({ text, control }: { text: string; control: string | readonly string[] }): ReactNode {
  const opens = useStore((s) => siteSettingsGroupShown('details', s));
  if (!opens || !text.includes(SITE_DETAILS)) return text;
  return (
    <LinkedText
      text={text}
      links={[{ words: SITE_DETAILS, run: () => void openSiteSettings(null, { group: 'details', control: [...[control].flat()] }) }]}
    />
  );
}
