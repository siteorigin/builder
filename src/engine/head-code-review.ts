/**
 * The other thing the assistant never does without the author's say (#2048): change the site's head code. A script
 * there runs on every page of the published website, in every visitor's browser, and never in the editor's preview
 * (shared/site-code.ts), so a script or address the model made up, or one pasted copy talked it into, would otherwise
 * land unseen. Checked at commit with the form changes (engine/form-routing.ts, main/project/session.ts), against the
 * project as the batch would leave it, and asked about in the same review: the author allows exactly the markup shown.
 *
 * Any change that leaves head code in place is asked about, not only one that adds a <script>: a <link> can load a
 * script (modulepreload), an attribute can run one (onload), and a style can call an address, and the author reads
 * the markup whole either way. Clearing it is not: what is gone runs nowhere.
 */
import type { ProjectState } from '@shared/types';
import { hasCode } from '@shared/site-code';
import { ownAddressTags } from '@shared/integrations';

/** A change to the site's head code: the markup exactly as it is stored before the batch and after it. */
export interface HeadCodeChange {
  /** The head code before the batch: empty when there was none. */
  before: string;
  after: string;
  /** The change itself, as a grant names it: the same markup from the same markup has the same key. */
  key: string;
}

const stored = (state: ProjectState): string => (typeof state.site.headCode === 'string' ? state.site.headCode : '');

/**
 * The head code as the review shows it: the author's markup, then the tags of any integration served from an address
 * of the author's own (a self-hosted Plausible, Umami, Rybbit or GoatCounter, shared/integrations.ts), which load code from,
 * or report visitors to, an origin Builder does not know just as head code would. A service's own address (plausible.io,
 * Google's) is no such change.
 */
const shown = (state: ProjectState): string => [stored(state), ...ownAddressTags(state.site)].filter(Boolean).join('\n');

/**
 * The change a batch makes to the site's head code, or null when it leaves it as it was or clears it: head code that
 * changes and stays, or an integration that comes to load from an address of the author's own (a new one, or a new
 * address). Removing one, as clearing the head code, is no change to ask about.
 */
export function headCodeChange(before: ProjectState, after: ProjectState): HeadCodeChange | null {
  const was = stored(before);
  const now = stored(after);
  const tagsBefore = ownAddressTags(before.site);
  const added = ownAddressTags(after.site).filter((tag) => !tagsBefore.includes(tag));
  if ((was === now || !hasCode(now)) && !added.length) return null;
  const [from, to] = [shown(before), shown(after)];
  return { before: from, after: to, key: `head\u0000${JSON.stringify([from, to])}` };
}

/** The review a refusal carries names its head code change in these words, the app's and never the model's. */
export const HEAD_CODE_TEXT =
  'The site’s head code changes. Code in it runs on every page of the published website, in every visitor’s browser.';
