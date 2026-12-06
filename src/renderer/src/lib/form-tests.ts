/**
 * What a publish's receipt says about testing the website's forms once it is live (#2657): which pages to send a test
 * from, each named by its own kind of form (#3679), in a sentence.
 */
import type { HostingFormTest } from '@shared/hosting';

/** The pages to send a test from, in a sentence: "Contact (/contact/) and Quote (/quote/)". */
export const listedPages = (pages: readonly string[]) => (pages.length === 1 ? pages[0] : `${pages.slice(0, -1).join(', ')} and ${pages[pages.length - 1]}`);

/** What a test from a form is called: an inquiry from a contact form, a signup from a signup form. */
const TEST_NAMES = { contact: 'test inquiry', signup: 'test signup' } as const;

/**
 * What a later publish's receipt suggests for the forms that went live new or changed (#2657): a test from each one's
 * page on the live site, the only place a message goes where visitors' will, each called by its own form's kind
 * (#3679): "Send a test inquiry from Contact (/contact/) and a test signup from Home (/) …". Once the site answers, when
 * its check failed. A first publish says it among its next steps (FirstPublishSteps).
 */
export function formTestLine(tests: readonly HostingFormTest[], unverified = false): string {
  const kinds = (['contact', 'signup'] as const)
    .map((form) => ({ form, pages: [...new Set(tests.filter((t) => t.form === form).map((t) => t.page))] }))
    .filter((k) => k.pages.length > 0);
  if (!kinds.length) return '';
  const each = kinds.map((k) => `a ${TEST_NAMES[k.form]} from ${listedPages(k.pages)}`);
  // Two kinds, one of them from several pages: a comma keeps the second kind's "and" from reading as another page.
  const joined = each.join(kinds.some((k) => k.pages.length > 1) ? ', and ' : ' and ');
  const send = `send ${joined} on the live site, and check that ${kinds.reduce((n, k) => n + k.pages.length, 0) > 1 ? 'each' : 'it'} reaches you.`;
  return unverified ? `Once the live site answers, ${send}` : `${send[0].toUpperCase()}${send.slice(1)}`;
}
