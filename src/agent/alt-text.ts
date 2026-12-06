import type { Diagnostic } from '@pipeline/validate';

/**
 * Pictures a run leaves without alt text (#3967). The model cannot see a picture, so one the author picked by sight
 * whose library entry suggests no alt text is placed blank unless the author is asked what it shows. The validator's
 * ALT_MISSING warning never stops a run, so the run says so itself: it asks the model once to ask the author, and names
 * what is still blank on the result.
 */

/** Where a missing description is: its owner, node and field, or its site. Never its words, which name a page's title. */
const placeOf = (d: Diagnostic) => `${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}|${d.nodeId ?? ''}|${d.site ?? ''}|${d.at ? `${d.at.prop}|${d.at.itemId ?? ''}|${d.at.field ?? ''}` : ''}`;

/** The ALT_MISSING warnings in `after` that `before` did not have, each place matched once. */
export function introducedMissingAlt(before: readonly Diagnostic[], after: readonly Diagnostic[]): Diagnostic[] {
  const left = new Map<string, number>();
  for (const d of before) if (d.code === 'ALT_MISSING') left.set(placeOf(d), (left.get(placeOf(d)) ?? 0) + 1);
  return after.filter((d) => {
    if (d.code !== 'ALT_MISSING') return false;
    const n = left.get(placeOf(d)) ?? 0;
    left.set(placeOf(d), n - 1);
    return n <= 0;
  });
}

/** How many pictures one nudge names; the rest are counted. */
const NUDGE_LIMIT = 8;

/** Sent once when a run finishes with pictures it left without alt text. */
export function missingAltNudge(found: readonly Diagnostic[]): string {
  const where = (d: Diagnostic) => [d.owner ? `${d.owner.kind} ${d.owner.id}` : '', d.nodeId ? `node ${d.nodeId}` : '', d.at ? `prop ${d.at.prop}${d.at.itemId ? `, item ${d.at.itemId}` : ''}${d.at.field ? `, field ${d.at.field}` : ''}` : ''].filter(Boolean).join(', ');
  const lines = found.slice(0, NUDGE_LIMIT).map((d) => `- ${d.message}${where(d) ? ` (${where(d)})` : ''}`);
  if (found.length > NUDGE_LIMIT) lines.push(`- …and ${found.length - NUDGE_LIMIT} more like these.`);
  return [
    'Pictures this request placed have no alt text, so screen readers and search engines get nothing for them:',
    ...lines,
    "You cannot see them. Ask the author with request_clarification what each shows (one question, with a choice to set it later), then write their words as its alt text, or mark a picture decorative when they say it shows nothing a visitor needs. Never use a picture's description, a private note. If the author leaves it for later, finish and say in your reply that its alt text still needs writing."
  ].join('\n');
}

/** The result card's row for a picture the run left without alt text. */
// The node image's warning says only what is missing; the others already say what to do.
export const missingAltCheck = (d: Diagnostic): string => (/has no alternative text\.$/.test(d.message) ? `${d.message} Add a few words saying what it shows.` : d.message);
