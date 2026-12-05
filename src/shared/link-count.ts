import type { LinkCount, LinkType, LinkValue } from './types';

/**
 * Counting clicks on a chosen link (#3614): a link that leads off the site (a web address) or to a file (a document)
 * can be marked so that each click records one event, named by the author or by the link's own words, in every
 * analytics service the site has added that records events (generator/link-events.ts). Only the mark is stored, on
 * the link itself, so two links to the same address are counted (or not) each on its own.
 */

/** The kinds of link a click can be counted on: another site's address, and one of the site's documents. */
export const COUNTED_LINK_TYPES: readonly LinkType[] = ['url', 'document'];

/**
 * The attribute a counted link's anchor carries on the website: the event's name, or empty for the link's own words.
 * The site's click listener (generator/link-events.ts) reads it; the editor's preview has no listener.
 */
export const LINK_EVENT_ATTR = 'data-siteorigin-event';

/** The longest event name kept, in characters: Umami's limit, the shortest of the services that take any name. */
export const LINK_EVENT_MAX = 50;

/** Whether a kind of link can have its clicks counted. */
export const countable = (type: unknown): boolean => (COUNTED_LINK_TYPES as readonly unknown[]).includes(type);

/** An event name as kept: its words with one space between them, and nothing around them. */
export const eventText = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/** Whether two counts say the same: both off, or both on under one name as a report shows it, however it was spaced. */
export const sameCount = (a: LinkCount | null | undefined, b: LinkCount | null | undefined): boolean => !a === !b && eventText(a?.event) === eventText(b?.event);

/** Why an event name (as eventText keeps it) cannot be used, or null when it can: empty means the link's own words. */
export function linkEventProblem(name: string): string | null {
  if (name.length > LINK_EVENT_MAX) return `An event name is at most ${LINK_EVENT_MAX} characters.`;
  // Control characters, which a pasted name can carry, show as nothing in any report.
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return 'An event name is words, without control characters.';
  return null;
}

/** Why the name a dialog holds for a count cannot be applied, or null: a live dialog holds what is typed, as typed. */
export const countProblem = (count: LinkCount | undefined): string | null => (count?.event ? linkEventProblem(eventText(count.event)) : null);

/**
 * The mark a link carries, as the site uses it, or undefined when its clicks are not counted: only on a kind of link
 * that can be counted, and with a name only when it is one that can be used (a hand edit's other name counts under the
 * link's own words).
 */
export function linkCount(link: unknown): LinkCount | undefined {
  if (!link || typeof link !== 'object' || !countable((link as LinkValue).type)) return undefined;
  return readCount((link as LinkValue).count);
}

/**
 * A count as a link holds it, read for what it can say and never refused, as a link's rel is (a stored link a hand edit
 * left goes back through the engine with every edit of what holds it): `true` or an object counts, under its name when
 * that is one that can be used and the link's own words otherwise; anything else does not.
 */
export function readCount(count: unknown): LinkCount | undefined {
  if (count === true) return {};
  if (!count || typeof count !== 'object' || Array.isArray(count)) return undefined;
  const event = eventText((count as LinkCount).event);
  return event && !linkEventProblem(event) ? { event } : {};
}

/**
 * Whether a component draws its links so that their clicks can be counted: one built in the editor draws them with the
 * site's Link, and code of its own does where it uses that or Action, or writes LINK_EVENT_ATTR itself; the links in
 * its rich text (`inText`) also where it renders that with RichText, whose links are the site's Link. The Foundation
 * header draws its own anchors, so its links are not offered the choice until it writes the attribute.
 */
export const countsLinks = (def: { source?: string }, inText = false): boolean =>
  typeof def.source !== 'string' || (inText ? /\/(?:Link|Action|RichText)\.svelte['"]|data-siteorigin-event/ : /\/(?:Link|Action)\.svelte['"]|data-siteorigin-event/).test(def.source);

/**
 * The link with its clicks counted under `count` (`{}` for the link's own words), or not counted (undefined): kept
 * only on a kind of link that can be counted, so a change of kind lets it go.
 */
export function withCount<T extends LinkValue>(link: T, count: LinkCount | undefined): T {
  const { count: _count, ...rest } = link;
  if (!count || !countable(link.type)) return rest as T;
  const event = eventText(count.event);
  return { ...rest, count: event ? { event } : {} } as T;
}
