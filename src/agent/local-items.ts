/** A name can occur in a list entry as well as a section, for example in
 * the organisation after a person's role. Treat a single match as evidence
 * to show, never as permission to move or rewrite anything. */
import { maskCode } from '@shared/chat-mentions';
import { placementItems } from '@shared/item-styles';
import type { ListProp, ProjectState } from '@shared/types';
import type { SectionRead } from './section-edit';

const words = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();

interface Entry {
  item: number;
  label: string;
  start: number;
  end: number;
}

/** Only two different, non-overlapping phrases can locate a pair. The order
 * of the words need not be the order the author wants on the page. */
export function mentionedItems(request: string, list: ListProp, items: readonly unknown[]): Entry[] {
  if (list.feed || items.length < 2) return [];
  const phrase = ' ' + words(request) + ' ';
  const matches: Entry[] = [];
  for (const [index, row] of items.entries()) {
    if (!row || typeof row !== 'object') continue;
    for (const [field, cell] of Object.entries(list.fields)) {
      if (cell.type !== 'string' || !Object.hasOwn(row, field)) continue;
      const value = (row as Record<string, unknown>)[field];
      if (typeof value !== 'string' || value.length > 160) continue;
      for (const part of [value, ...value.split(/[,，]/u).slice(1)]) {
        const label = words(part);
        if (label.length < 4 || !/\p{L}/u.test(label)) continue;
        const start = phrase.indexOf(' ' + label + ' ');
        if (start < 0) continue;
        if (matches.length === 2) return [];
        matches.push({ item: index + 1, label: part.trim(), start, end: start + label.length });
        break;
      }
      if (matches.at(-1)?.item === index + 1) break;
    }
  }
  if (matches.length === 2) {
    matches.sort((a, b) => a.start - b.start);
    if (matches[0].end > matches[1].start) return [];
  }
  return matches;
}

/** Use final positions even if removing the moving item shifts the other
 * entry up by one. Offer both directions. */
function pairHint(first: number, second: number) {
  const before = first < second ? second - 1 : second;
  return `to place item ${first} before item ${second}, use to ${before}. For the position after it, use to ${before + 1}`;
}

// Give the optional arithmetic hint only for relative placement. Simply
// naming two entries (for example in a comparison) is not a direction.
const placement =
  /(?:^| )(?:before|after|ahead of|behind|in front of|above|below|vor|nach|hinter|antes de|después de|delante de|detrás de|avant|après|devant|derrière|prima di|dopo|depois de|voor|na|vóór|قبل|بعد)$/u;

/** Put only validated field coordinates in the tool menu, never text from
 * the question or site. A truncated list gives no position hint. */
export function itemPositionHint(state: ProjectState, read: SectionRead, request: string) {
  if (read.shared) return '';
  const page = state.pages[read.pageId];
  const query = maskCode(request).replace(/`[^`]*`/gu, ' ');
  const hints: string[] = [];
  for (const [nodeId, props] of read.props) {
    const node = page?.nodes[nodeId];
    if (node?.kind !== 'instance' || !/^[\w-]{1,64}$/u.test(nodeId)) continue;
    const def = state.components[node.definitionId];
    if (!def) continue;
    for (const [key, shown] of Object.entries(props)) {
      const list = def.properties[key];
      if (!/^[\w-]{1,64}$/u.test(key) || list?.type !== 'list' || list.feed || Object.hasOwn(node.listSources ?? {}, key)) continue;
      if (!Array.isArray(shown) || shown.length < 2 || shown.length > 40) continue;
      const rows = placementItems(def, node, key);
      if (rows.length !== shown.length || rows.some((row, i) => row.id !== shown[i]?.id)) continue;
      const [match, other] = mentionedItems(query, list, shown);
      if (!match) continue;
      if (other && !placement.test(words(query).slice(match.end, other.start).trim())) continue;
      const detail = other ? pairHint(match.item, other.item) : 'item ' + match.item + ' of ' + rows.length;
      hints.push(nodeId + ', field ' + key + ', ' + detail);
      if (hints.length > 2) return '';
    }
  }
  return hints.length
    ? ' Matching entries use nodeId ' +
        hints.join(' and ') +
        '. To reorder one item use action move with item and to. move_section moves the whole section.'
    : '';
}
