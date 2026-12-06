import type { Diagnostic } from '@pipeline/validate';
import type { OwnerRef, ProjectState } from '@shared/types';
import { treeFor } from '@shared/model';

/**
 * Pictures a run leaves without alt text (#3967). The model cannot see a picture, so one the author picked by sight
 * whose library entry suggests no alt text is placed blank unless the author is asked what it shows. The validator's
 * ALT_MISSING warning never stops a run, so the run says so itself: it asks the model once to ask the author, and names
 * what is still blank on the result.
 */

/** The library picture a node image's warning is about, read from the field it names: '' when it names none. */
function assetAt(state: ProjectState, d: Diagnostic): string {
  if (!d.owner || !d.nodeId || !d.at) return '';
  const tree = treeFor(state, d.owner as OwnerRef);
  const node = tree && Object.hasOwn(tree.nodes, d.nodeId) ? tree.nodes[d.nodeId] : undefined;
  if (!node) return '';
  // A placement with no value of its own shows its component's default, as the validator reads it.
  const def =
    node.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  let v: unknown =
    node.kind === 'image'
      ? node.image
      : node.kind !== 'instance'
        ? undefined
        : Object.hasOwn(node.props, d.at.prop)
          ? node.props[d.at.prop]
          : def && Object.hasOwn(def.properties, d.at.prop)
            ? def.properties[d.at.prop].default
            : undefined;
  const { itemId, field } = d.at;
  if (itemId !== undefined)
    v = Array.isArray(v) ? (v as Array<Record<string, unknown>>).find((x) => x && typeof x === 'object' && x.id === itemId) : undefined;
  if (field !== undefined) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[field] : undefined;
  const id = v && typeof v === 'object' ? (v as { assetId?: unknown }).assetId : undefined;
  return typeof id === 'string' ? id : '';
}

/**
 * Where a missing description is, and of which picture: its owner, node and field (or its site), and the library
 * picture there, so a blank photo swapped for another blank one is new. Never its words, which name a page's title.
 */
const placeOf = (state: ProjectState, d: Diagnostic) =>
  `${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}|${d.nodeId ?? ''}|${d.site ?? ''}|${d.at ? `${d.at.prop}|${d.at.itemId ?? ''}|${d.at.field ?? ''}` : ''}|${assetAt(state, d)}`;

/** The ALT_MISSING warnings in `after` (of `afterState`) that `before` (of `beforeState`) did not have, each place matched once. */
export function introducedMissingAlt(
  before: readonly Diagnostic[],
  after: readonly Diagnostic[],
  beforeState: ProjectState,
  afterState: ProjectState
): Diagnostic[] {
  const left = new Map<string, number>();
  for (const d of before) if (d.code === 'ALT_MISSING') left.set(placeOf(beforeState, d), (left.get(placeOf(beforeState, d)) ?? 0) + 1);
  return after.filter((d) => {
    if (d.code !== 'ALT_MISSING') return false;
    const key = placeOf(afterState, d);
    const n = left.get(key) ?? 0;
    left.set(key, n - 1);
    return n <= 0;
  });
}

/** How many pictures one nudge names; the rest are counted. */
const NUDGE_LIMIT = 8;

/** Sent once when a run finishes with pictures it left without alt text. */
export function missingAltNudge(found: readonly Diagnostic[]): string {
  const where = (d: Diagnostic) =>
    [
      d.owner ? `${d.owner.kind} ${d.owner.id}` : '',
      d.nodeId ? `node ${d.nodeId}` : '',
      d.at ? `prop ${d.at.prop}${d.at.itemId ? `, item ${d.at.itemId}` : ''}${d.at.field ? `, field ${d.at.field}` : ''}` : ''
    ]
      .filter(Boolean)
      .join(', ');
  const lines = found.slice(0, NUDGE_LIMIT).map((d) => `- ${d.message}${where(d) ? ` (${where(d)})` : ''}`);
  if (found.length > NUDGE_LIMIT) lines.push(`- …and ${found.length - NUDGE_LIMIT} more like these.`);
  return [
    'Pictures this request placed have no alt text, so screen readers and search engines get nothing for them:',
    ...lines,
    "You cannot see them. Use a picture's altSuggestion when it has one. Otherwise ask the author with request_clarification what each shows (one question, with a choice to set it later), then write their words as its alt text, or mark a picture decorative when they say it shows nothing a visitor needs. Never use a picture's description, a private note. Never ask again about a picture the author already chose to set later: leave it, and say in your reply that its alt text still needs writing."
  ].join('\n');
}

/** The result card's row for a picture the run left without alt text. */
// The node image's warning says only what is missing; the others already say what to do.
export const missingAltCheck = (d: Diagnostic): string =>
  /has no alternative text\.$/.test(d.message) ? `${d.message} Add a few words saying what it shows.` : d.message;
