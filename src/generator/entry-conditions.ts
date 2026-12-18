/**
 * The conditions on an entry's values that what a collection's layout shows depends on, and whether two things showing
 * under such conditions can show on one entry's page together.
 */
import { conditionRef, isComparison, isEntryBinding, type Condition, type ConditionValue, type GraphNode } from '@shared/types';
import { entryValuePresent } from '@shared/entry-fields';

/** One thing an entry's value must be for a node to show: there, not there, one value, or any other than it. */
export interface EntryCondition {
  /** The value read: the entry's field, and whether as stored or as a placed section is given it. */
  key: string;
  test: 'present' | 'absent' | 'is' | 'not';
  value?: ConditionValue;
}

/** "Not yes" is "no": only a yes/no value is compared with one, and it always holds one or the other. */
const settled = (c: EntryCondition): EntryCondition =>
  c.test === 'not' && typeof c.value === 'boolean' ? { ...c, test: 'is', value: !c.value } : c;

const OPPOSITE = { present: 'absent', absent: 'present', is: 'not', not: 'is' } as const;
const opposite = (c: EntryCondition): EntryCondition => settled({ ...c, test: OPPOSITE[c.test] });

/**
 * What a node's own `when` and `unless` ask of the entry. `read` gives what a condition's binding reads: itself on the
 * layout (`inDesign` false), or the entry's field given to the property a placed design's condition tests.
 */
export function entryConditions(n: GraphNode, inDesign: boolean, read: (ref: unknown) => unknown): EntryCondition[] {
  const of = (c: Condition | undefined, negate: boolean): EntryCondition[] => {
    const ref = c && conditionRef(c);
    const from = isEntryBinding(ref) ? ref : read(ref);
    if (!isEntryBinding(from)) return [];
    // A placed section is given a value as readers see it, which may be there where the stored one counts as none.
    const key = `${inDesign ? 'given' : 'stored'}:${from.$entry}`;
    const own: EntryCondition = !isComparison(c)
      ? { key, test: 'present' }
      : 'eq' in c
        ? { key, test: 'is', value: c.eq }
        : settled({ key, test: 'not', value: c.ne });
    return [negate ? opposite(own) : own];
  };
  return [...of(n.when, false), ...of(n.unless, true)];
}

/** Whether no entry's value meets both conditions. */
function contradict(a: EntryCondition, b: EntryCondition): boolean {
  if (a.key !== b.key) return false;
  if (a.test !== 'is') return b.test === 'is' ? contradict(b, a) : a.test !== b.test && a.test !== 'not' && b.test !== 'not';
  if (b.test === 'is') return a.value !== b.value;
  if (b.test === 'not') return a.value === b.value;
  // A zero an entry gives counts as there, and one it leaves at the default does not: it may be either.
  return a.value !== 0 && entryValuePresent(a.value) !== (b.test === 'present');
}

/** Whether one entry's page can show both of two things showing under these conditions. */
export const canShowTogether = (a: readonly EntryCondition[] = [], b: readonly EntryCondition[] = []): boolean =>
  !a.some((x) => b.some((y) => contradict(x, y)));

/**
 * Whether some entry that shows one of `gone` shows none of `rest`, each given as the conditions it shows under: without
 * any, it always shows.
 */
export function canLeaveNone(gone: ReadonlyArray<readonly EntryCondition[]>, rest: ReadonlyArray<readonly EntryCondition[]>): boolean {
  // Each of the rest is kept from showing by one of its conditions failing, none of which may contradict another.
  const without = (held: readonly EntryCondition[], i: number): boolean =>
    i === rest.length || rest[i].some((c) => canShowTogether(held, [opposite(c)]) && without([...held, opposite(c)], i + 1));
  return gone.some((g) => canShowTogether(g, g) && without(g, 0));
}
