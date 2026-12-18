/**
 * The conditions on an entry's values that what a collection's layout shows depends on, and whether two things showing
 * under such conditions can show on one entry's page together.
 */
import { conditionRef, isComparison, isEntryBinding, type Condition, type ConditionValue, type GraphNode, type PropSchema } from './types';
import { entryValuePresent } from './entry-fields';

/** One thing an entry's value must be for a node to show: there, not there, one value, or any other than it. */
export interface EntryCondition {
  /** The value read: the entry's field, and whether as stored or as a placed section is given it. */
  key: string;
  test: 'present' | 'absent' | 'is' | 'not';
  value?: ConditionValue;
  /** The field is a yes/no one, always holding one or the other: every condition on it is then that it is one of them. */
  yesNo?: boolean;
}

/** What an entry's field holds, by the name a binding reads it by, as the collection declares it. */
export type EntryFieldType = (field: string) => PropSchema['type'] | undefined;

const settled = (c: EntryCondition): EntryCondition => {
  if (!c.yesNo) return c;
  if (c.test === 'present' || c.test === 'absent') return { ...c, test: 'is', value: c.test === 'present' };
  return c.test === 'not' && typeof c.value === 'boolean' ? { ...c, test: 'is', value: !c.value } : c;
};

const OPPOSITE = { present: 'absent', absent: 'present', is: 'not', not: 'is' } as const;
const opposite = (c: EntryCondition): EntryCondition => settled({ ...c, test: OPPOSITE[c.test] });

/**
 * What a node's own `when` and `unless` ask of the entry. `read` gives what a condition's binding reads: nothing more
 * on the layout (`inDesign` false), or the entry's field given to the property a placed design's condition tests.
 */
export function entryConditions(
  n: GraphNode,
  inDesign: boolean,
  read: (ref: unknown) => unknown,
  typeOf: EntryFieldType
): EntryCondition[] {
  const of = (c: Condition | undefined, negate: boolean): EntryCondition[] => {
    const ref = c && conditionRef(c);
    const from = isEntryBinding(ref) ? ref : read(ref);
    if (!isEntryBinding(from)) return [];
    const type = typeOf(from.$entry);
    // A placed section is given a value as readers see it, which may differ from the stored one, or be there where that
    // counts as none (a zero). Words are there in both or in neither.
    const given = inDesign && (isComparison(c) || type !== 'string');
    const on = { key: `${given ? 'given' : 'stored'}:${from.$entry}`, ...(type === 'boolean' && !inDesign ? { yesNo: true } : {}) };
    const own: EntryCondition = !isComparison(c)
      ? { ...on, test: 'present' }
      : 'eq' in c
        ? { ...on, test: 'is', value: c.eq }
        : { ...on, test: 'not', value: c.ne };
    return [negate ? opposite(own) : settled(own)];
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

/** Whether one entry's page can show both of two things showing under these conditions, which either may never meet itself. */
export function canShowTogether(a: readonly EntryCondition[] = [], b: readonly EntryCondition[] = []): boolean {
  const all = [...a, ...b];
  return !all.some((x, i) => all.slice(i + 1).some((y) => contradict(x, y)));
}

/** How many ways canLeaveNone tries, for one question, before it gives the answer its caller takes when it cannot tell. */
export const TRIES = 5000;

/** How many of the rest canLeaveNone keeps from showing at once, one within another, before it stops: past them, the stack could run out. */
const DEPTH = 1000;

/** How canLeaveNone answers a question it cannot settle, and how long it may try. */
export interface LeaveNoneLimits {
  /** The answer once the ways to try run out: by default, that some entry may be left with none. */
  unsure?: boolean;
  /** Tries shared by every question asked with it, each taking one; a question still stops at TRIES of its own. */
  budget?: { left: number };
}

/** Whether a condition holds for every entry: every entry has its title. */
const always = (c: EntryCondition) => c.test === 'present' && c.key.slice(c.key.indexOf(':') + 1) === 'title';

/**
 * Whether some entry that shows one of `gone` may show none of `rest`, each given as the conditions it shows under:
 * without any, or with only ones every entry meets, it always shows.
 */
export function canLeaveNone(
  gone: ReadonlyArray<readonly EntryCondition[]>,
  rest: ReadonlyArray<readonly EntryCondition[]>,
  { unsure = true, budget }: LeaveNoneLimits = {}
): boolean {
  if (rest.some((r) => r.every(always))) return false;
  // Headings showing under the same conditions are one case; those with the fewest ways to fail are settled first.
  const cases = [...new Map(rest.map((r) => [JSON.stringify(r), r.filter((c) => !always(c))])).values()].sort(
    (a, b) => a.length - b.length
  );
  let tries = 0;
  let out = false;
  // Each of the rest is kept from showing by one of its conditions failing, none of which may contradict another. Once
  // the tries run out, nothing more is tried.
  const without = (held: readonly EntryCondition[], i: number): boolean => {
    if (i === cases.length) return true;
    if (tries >= TRIES || i >= DEPTH || (budget && budget.left <= 0)) {
      out = true;
      return false;
    }
    tries++;
    if (budget) budget.left--;
    return cases[i].some((c) => !out && !held.some((x) => contradict(x, opposite(c))) && without([...held, opposite(c)], i + 1));
  };
  return gone.some((g) => !out && canShowTogether(g) && without(g, 0)) || (out && unsure);
}
