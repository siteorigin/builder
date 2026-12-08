/**
 * JSON for comparing documents that may have been written with their keys in another order (#4613): every object's
 * keys sorted, so the same value written two ways gives the same text. Arrays keep their order, and so does every
 * record found under a key named in `ordered`, where the order of its members is part of what it says (a component's
 * properties, the order the editor offers them in, say); their values are sorted inside all the same.
 */
export function orderlessJson(value: unknown, ordered: ReadonlySet<string> = NONE): string {
  return JSON.stringify(value, function (key, v: unknown) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    // The array's own index keys name no record: only an object's member key keeps its value's order.
    if (ordered.has(key) && !Array.isArray(this)) return v;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) Object.defineProperty(out, k, { value: (v as Record<string, unknown>)[k], enumerable: true });
    return out;
  });
}

const NONE: ReadonlySet<string> = new Set();
