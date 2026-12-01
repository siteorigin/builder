/**
 * What a publish's receipt says about testing the website's forms once it is live (#2657): which pages to send a test
 * from, in a sentence.
 */

/** The pages to send a test from, in a sentence: "Contact (/contact/) and Quote (/quote/)". */
export const listedPages = (pages: readonly string[]) => (pages.length === 1 ? pages[0] : `${pages.slice(0, -1).join(', ')} and ${pages[pages.length - 1]}`);

/** What a test from the website's form is called: an inquiry from a contact form, a signup from a signup form. */
const testName = (form: 'contact' | 'signup' | null) => (form === 'signup' ? 'test signup' : 'test inquiry');

/**
 * What a later publish's receipt suggests for the forms that went live new or changed (#2657): a test from each one's
 * page on the live site, the only place a message goes where visitors' will. Once the site answers, when its check
 * failed. A first publish says it among its next steps (FirstPublishSteps).
 */
export function formTestLine(pages: readonly string[], form: 'contact' | 'signup' | null = 'contact', unverified = false): string {
  if (!pages.length) return '';
  const send = `send a ${testName(form)} from ${listedPages(pages)} on the live site, and check that it reaches you.`;
  return unverified ? `Once the live site answers, ${send}` : `${send[0].toUpperCase()}${send.slice(1)}`;
}
