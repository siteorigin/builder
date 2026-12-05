/**
 * Another thing the assistant never does without the author's say (#3615): stop the website asking visitors for
 * consent. While it asks, every integration and the head code's scripts and outside resources wait for a visitor's yes
 * (generator/privacy-consent.ts), and so does a form's Turnstile check (generator/turnstile.ts); switched off, all of
 * them load on the first page for every visitor. Checked at commit with the form, head code and Site search changes
 * (engine/form-routing.ts, main/project/session.ts), against the project as the batch would leave it, and asked about
 * in the same review: the author allows exactly what the review names.
 *
 * Only a batch that switches asking off is asked about, and only while something in the site it leaves would still
 * have waited: switching it off with nothing waiting, or in a batch that also removes everything that waited, releases
 * nothing.
 */
import type { ProjectState } from '@shared/types';
import { asksConsent, usableIntegrations } from '@shared/integrations';
import { headCodeByConsent, siteHeadCode } from '@shared/site-code';
import { publishedHeadParts } from '@generator/privacy-consent';
import { showsTurnstile } from '@generator/turnstile';

/** A batch that stops the site asking for consent: what then loads without asking, in the app's words. */
export interface ConsentChange {
  /** Each thing that waited for a visitor's consent and no longer does, as a sentence reads it: an integration by name, head code, Turnstile. */
  loads: string[];
  /** The change itself, as a grant names it: the same release of the same markup and checks has the same key. */
  key: string;
}

/** What the head code's held part is called in a review. */
export const CONSENT_HEAD_CODE = 'the head code’s scripts and outside resources';
/** What a form's Turnstile check is called in a review. */
export const CONSENT_TURNSTILE = 'Cloudflare Turnstile’s check on forms';

/**
 * The change a batch makes by switching off "Ask visitors for consent", or null when it leaves it on, it was off
 * already, or nothing in the site the batch leaves would have waited for consent: the site as it is after the batch,
 * read as if it still asked, so an integration the same batch adds counts as one it releases.
 */
export function consentChange(before: ProjectState, after: ProjectState): ConsentChange | null {
  if (!asksConsent(before.site) || asksConsent(after.site)) return null;
  const { waits } = publishedHeadParts({ ...after.site, privacyConsent: true });
  const turnstile = showsTurnstile(after);
  if (!waits && !turnstile) return null;
  const loads = [
    ...usableIntegrations(after.site).map(({ integration }) => integration.name),
    ...(headCodeByConsent(siteHeadCode(after.site)).waits ? [CONSENT_HEAD_CODE] : []),
    ...(turnstile ? [CONSENT_TURNSTILE] : [])
  ];
  return { loads, key: `consent\u0000${JSON.stringify([waits, turnstile])}` };
}

/** The review a refusal carries names its consent change in these words, the app's and never the model's. */
export const consentText = (change: Pick<ConsentChange, 'loads'>): string =>
  `The site stops asking visitors for consent, so this loads for every visitor without asking: ${listed(change.loads)}.`;

/** Words in a list, as a sentence reads them: "a", "a and b", "a, b and c". */
const listed = (words: readonly string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? ''));
