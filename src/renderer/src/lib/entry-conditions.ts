import type { BindingRef, ConditionValue, GraphNode, OwnerRef } from '@shared/types';
import { isBinding, isComparison, isEntryBinding } from '@shared/types';
import type { EditOperation } from '@shared/ops';

/**
 * When an element of a collection's layout (or of a collection loop's row) shows, as Entry content offers it: on
 * every entry, or only on the entries whose field has a value (`when: ref`), has none (`unless: ref`), is one value
 * (`when: { ref, eq }`) or is not that value (`when: { ref, ne }`). Any other condition (both set, a comparison in
 * `unless`, a read of something other than the entry) is shown as set elsewhere and is never rewritten by reading it.
 */

/** How the read key's entries are read: a layout's own entry (`$entry`) or a collection loop row's (`$item`). */
export type EntryReadKey = '$entry' | '$item';
/** Has a value, has none, is a value, is not that value. */
export type EntryTest = 'set' | 'unset' | 'eq' | 'ne';

export interface EntryRule {
  field: string;
  test: EntryTest;
  value?: ConditionValue;
}

/** The entry field a binding reads through `key`, or '' when it reads anything else. */
export function entryRead(v: unknown, key: EntryReadKey): string {
  if (key === '$entry') return isEntryBinding(v) ? v.$entry : '';
  return isBinding(v) && '$item' in v && typeof v.$item === 'string' ? v.$item : '';
}

/** The rule a node holds, null for none, or 'other' for a condition Entry content cannot show as one rule. */
export function readEntryRule(node: GraphNode, key: EntryReadKey): EntryRule | null | 'other' {
  const { when, unless } = node;
  if (when === undefined && unless === undefined) return null;
  if (when !== undefined && unless !== undefined) return 'other';
  if (unless !== undefined) {
    const field = entryRead(unless, key);
    return field ? { field, test: 'unset' } : 'other';
  }
  if (isComparison(when)) {
    const field = entryRead(when.ref, key);
    if (!field) return 'other';
    return 'eq' in when ? { field, test: 'eq', value: when.eq } : { field, test: 'ne', value: when.ne };
  }
  const field = entryRead(when, key);
  return field ? { field, test: 'set' } : 'other';
}

/** The operations that save `rule` on a node (`null`: shown on every entry), clearing whatever the node held before. */
export function entryRuleOps(owner: OwnerRef, node: GraphNode, key: EntryReadKey, rule: EntryRule | null): EditOperation[] {
  const ref = (field: string) => (key === '$entry' ? { $entry: field } : { $item: field }) as BindingRef;
  const ops: EditOperation[] = [];
  const clear = (field: 'when' | 'unless') => ops.push({ type: 'node.setBinding', owner, nodeId: node.id, field, binding: null });
  if (!rule) {
    if (node.when !== undefined) clear('when');
    if (node.unless !== undefined) clear('unless');
    return ops;
  }
  if (rule.test === 'unset') {
    if (node.when !== undefined) clear('when');
    ops.push({ type: 'node.setBinding', owner, nodeId: node.id, field: 'unless', binding: ref(rule.field) });
    return ops;
  }
  if (node.unless !== undefined) clear('unless');
  const compared = (rule.test === 'eq' || rule.test === 'ne') && rule.value !== undefined ? { [rule.test]: rule.value } : {};
  ops.push({ type: 'node.setBinding', owner, nodeId: node.id, field: 'when', binding: ref(rule.field), ...compared } as EditOperation);
  return ops;
}
