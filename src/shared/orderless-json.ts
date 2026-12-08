/**
 * JSON for comparing documents that may have been written with their keys in another order (#4613): every object's
 * keys sorted, so the same value written two ways gives the same text. Arrays keep their order, and so does each
 * record `keepsOrder` names by its path from the root (its keys, or an array's indexes), where the order of its members
 * is part of what it says (a component's properties, the order the editor offers them in, say); the values in it are
 * sorted all the same.
 */
export function orderlessJson(value: unknown, keepsOrder: (path: readonly string[]) => boolean = () => false): string {
  return JSON.stringify(sorted(value, [], keepsOrder));
}

function sorted(value: unknown, path: string[], keepsOrder: (path: readonly string[]) => boolean): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v, i) => sorted(v, [...path, String(i)], keepsOrder));
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (!keepsOrder(path)) keys.sort();
  const out: Record<string, unknown> = {};
  // Defined, not assigned, so a member named __proto__ stays a member.
  for (const k of keys) Object.defineProperty(out, k, { value: sorted(record[k], [...path, k], keepsOrder), enumerable: true });
  return out;
}
