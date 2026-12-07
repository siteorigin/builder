/**
 * Foundation's Pricing comparison (`pricing.compare`) holds its plans in fixed object properties, in this order, each
 * with the key its features' values go by (`one`, and `oneNote` for its note). The first two always show; the third
 * and fourth each show only while they have a name, as the release's `has(planThree?.name)` gates them. The checks,
 * the Markdown copies and site search all read the plans from here, so they agree with the page on which it shows.
 */
export const COMPARE_PLANS = [
  { prop: 'planOne', key: 'one', optional: false },
  { prop: 'planTwo', key: 'two', optional: false },
  { prop: 'planThree', key: 'three', optional: true },
  { prop: 'planFour', key: 'four', optional: true }
] as const;

export type ComparePlanKey = (typeof COMPARE_PLANS)[number]['key'];

/** One plan the comparison shows: its fields as the placement holds them, and the key its features' values go by. */
export type ComparePlan = { key: ComparePlanKey; prop: string } & Partial<
  Record<'name' | 'price' | 'period' | 'actionLabel' | 'actionLink', unknown>
>;

/** A plan's object as the placement holds it, or an empty one. */
export const comparePlanValue = (props: Readonly<Record<string, unknown>>, prop: string): Record<string, unknown> => {
  const v = props[prop];
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
};

/**
 * The plans a comparison shows, in order: the first two always, the third and fourth while `named` says their name
 * shows. A fourth plan named while the third is not follows the second.
 */
export function shownComparePlans(props: Readonly<Record<string, unknown>>, named: (name: unknown) => boolean): ComparePlan[] {
  return COMPARE_PLANS.flatMap(({ prop, key, optional }) => {
    const value = comparePlanValue(props, prop);
    return !optional || named(value.name) ? [{ ...value, key, prop }] : [];
  });
}
