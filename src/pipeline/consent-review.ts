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
import { headCodeByConsent, headCodeLeftOut, siteHeadCode } from '@shared/site-code';
import { publishedHeadParts, widgetHosts } from '@generator/privacy-consent';
import { showsTurnstile } from '@generator/turnstile';
import type { ConsentChange } from '@engine/consent-review';

/** What the head code's held part is called in a review. */
export const CONSENT_HEAD_CODE = 'the head code’s scripts and outside resources';
/** What the head code's <noscript> fallbacks, left out while the site asks (headCodeLeftOut), are called in a review. */
export const CONSENT_HEAD_FALLBACKS = 'the head code’s fallbacks for visitors without JavaScript';
/** What a form's Turnstile check is called in a review. */
export const CONSENT_TURNSTILE = 'Cloudflare Turnstile’s check on forms';
/** What the site's embedded widgets are called in a review (#5511), with the sites their scripts load from. */
export const consentWidgets = (hosts: readonly string[]): string => `the scripts of embedded widgets from ${hosts.join(', ')}`;
/**
 * The change a batch makes by switching off "Ask visitors for consent", or null when it leaves it on, it was off
 * already, or nothing in the site the batch leaves would have waited for consent: the site as it is after the batch,
 * read as if it still asked, so an integration the same batch adds counts as one it releases.
 */
export function consentChange(before: ProjectState, after: ProjectState): ConsentChange | null {
  if (!asksConsent(before.site) || asksConsent(after.site)) return null;
  const { waits } = publishedHeadParts({ ...after.site, privacyConsent: true });
  const turnstile = showsTurnstile(after);
  // The head code's <noscript> fallbacks, left out while it asks, load for visitors without scripts once it stops.
  const left = headCodeLeftOut(siteHeadCode(after.site));
  // Embedded widgets wait for the visitor's yes too (#5511), and run without it once the site stops asking.
  const widgets = widgetHosts(after);
  if (!waits && !turnstile && !left && !widgets.length) return null;
  const loads = [
    ...usableIntegrations(after.site).map(({ integration }) => integration.name),
    ...(headCodeByConsent(siteHeadCode(after.site)).waits ? [CONSENT_HEAD_CODE] : []),
    ...(left ? [CONSENT_HEAD_FALLBACKS] : []),
    ...(turnstile ? [CONSENT_TURNSTILE] : []),
    ...(widgets.length ? [consentWidgets(widgets)] : [])
  ];
  return { loads, key: `consent\u0000${JSON.stringify([waits, turnstile, left, widgets])}` };
}
