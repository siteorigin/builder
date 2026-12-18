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

export function mentionedItem(request: string, list: ListProp, items: readonly unknown[]) {
  if (list.feed || items.length < 2) return;
  const phrase = ' ' + words(request) + ' ';
  let match: { item: number; label: string } | undefined;
  for (const [index, row] of items.entries()) {
    if (!row || typeof row !== 'object') continue;
    for (const [field, cell] of Object.entries(list.fields)) {
      if (cell.type !== 'string' || !Object.hasOwn(row, field)) continue;
      const value = (row as Record<string, unknown>)[field];
      if (typeof value !== 'string' || value.length > 160) continue;
      const found = [value, ...value.split(/[,，]/u).slice(1)].find((part) => {
        const label = words(part);
        return label.length >= 4 && /\p{L}/u.test(label) && phrase.includes(' ' + label + ' ');
      });
      if (!found) continue;
      if (match) return;
      match = { item: index + 1, label: found.trim() };
      break;
    }
  }
  return match;
}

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
      const match = mentionedItem(query, list, shown);
      if (!match) continue;
      hints.push(nodeId + ', field ' + key + ', item ' + match.item + ' of ' + rows.length);
      if (hints.length > 2) return '';
    }
  }
  return hints.length
    ? ' Matching entries use nodeId ' +
        hints.join(' and ') +
        '. To reorder one item use action move with item and to. move_section moves the whole section.'
    : '';
}
