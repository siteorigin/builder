/**
 * What Foundation's Schedule shows (#4206), for everything that reads a page's words without running its code: the
 * Markdown copies, the site's own search, the heading outline and Project health. Its markup lists the items in the
 * author's order under a heading for each run of items on the same day, so no outline can stand for it
 * (generator/shipped-outlines.ts); the grouping here is the component's own, and tests/unit/foundation-html.test.ts
 * holds the two together. For a definition as the app ships it only (rendersAsShipped): any other code decides for
 * itself what it shows.
 */
import type { ComponentDefinition, InstanceNode } from '@shared/types';
import { isBinding } from '@shared/types';
import { rendersAsShipped } from '@engine/shipped-copy';
import { itemHeadingFor } from '@shared/item-heading';
import { codePartsHidden } from './checks';

export interface ScheduleItem {
  time: string;
  title: string;
  details: string;
  place: string;
}
export interface ScheduleDay {
  /** The day's heading; '' for a run of items that name no day, which shows none. */
  label: string;
  items: ScheduleItem[];
}
export interface ScheduleSection {
  /** Its heading's words, or '' without one or while its placement hides it at every size. */
  heading: string;
  /** The level of its days' headings, one below its own. */
  dayLevel: number;
  /** Its runs of items in their order, each under its day's heading: '' too while the placement hides those headings. */
  days: ScheduleDay[];
}

const words = (v: unknown): string => (v && (typeof v === 'string' || typeof v === 'number') ? String(v).trim() : '');

/** Whether `def` is the Schedule as the app ships it. */
export const isScheduleSection = (def: ComponentDefinition): boolean => def.componentId === 'content.schedule' && rendersAsShipped(def);

/** What a placement of it shows with these effective values, less the parts the placement hides at every size. */
export function scheduleSection(def: ComponentDefinition, props: Readonly<Record<string, unknown>>, n: InstanceNode): ScheduleSection {
  // Each part inside the section, so hiding the section at some sizes and the part at the others hides it at all.
  const hidden = (...parts: string[]) => codePartsHidden(def, n, ['root', ...parts]);
  const schema = def.properties.items;
  const fields = schema?.type === 'list' ? schema.fields : {};
  // A row's value the placement never set is its field's default, as the site fills it in; a list handed in by the
  // design around it arrives as that design gives it.
  const filled = !isBinding(n.props.items);
  const field = (r: Record<string, unknown>, k: string) =>
    words(Object.hasOwn(r, k) || !filled ? r[k] : (fields[k] as { default?: unknown } | undefined)?.default);
  const runs: Array<ScheduleDay & { key: string }> = [];
  const [noItems, noTimes, noTitles, noDays] = [hidden('item'), hidden('item', 'time'), hidden('item', 'title'), hidden('day')];
  for (const r of Array.isArray(props.items) ? (props.items as unknown[]) : []) {
    if (!r || typeof r !== 'object') continue;
    const row = r as Record<string, unknown>;
    const [time, title, details, place] = ['time', 'title', 'details', 'place'].map((k) => field(row, k));
    if (!time && !title && !details && !place) continue;
    const label = field(row, 'day');
    const key = label.toLowerCase();
    // A day that comes back after another starts a run of its own, as the markup lists it.
    let run = runs.at(-1);
    if (!run || run.key !== key) runs.push((run = { key, label: noDays ? '' : label, items: [] }));
    const item = { time: noTimes ? '' : time, title: noTitles ? '' : title, details, place };
    if (!noItems && (item.time || item.title || details || place)) run.items.push(item);
  }
  return {
    heading: hidden('heading') ? '' : words(props.heading),
    dayLevel: Number(itemHeadingFor(props.headingLevel)[1]),
    days: runs.filter((d) => d.label || d.items.length).map(({ label, items }) => ({ label, items }))
  };
}
