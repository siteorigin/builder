/**
 * A tool's parameter schema as a cloud provider is sent it (#2072): the same schema, with each subtree it repeats
 * written once under `$defs` and referred to wherever it was, when that is shorter. Nothing a model may send changes:
 * writing every reference out again gives back exactly the input. The operation union repeats the same owner, style
 * and link shapes across dozens of operations, and every model turn sends every tool again, so this is paid for on
 * each turn of every run.
 *
 * Unlike `shareDefinitions` (strict-schema.ts), which reads the strict subset a grammar takes, this walks every
 * keyword that holds a schema (oneOf and allOf included) and keeps the definitions a schema already has. A schema with
 * a reference it cannot follow (anything but `#/$defs/<name>`), an `$id`, or old-style `definitions` is sent as it is.
 */

type Json = Record<string, unknown>;

const DEFS = '$defs';
const PREFIX = `#/${DEFS}/`;

const isRecord = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** Keywords whose value is one schema. */
const ONE = [
  'additionalProperties',
  'items',
  'not',
  'if',
  'then',
  'else',
  'contains',
  'propertyNames',
  'unevaluatedItems',
  'unevaluatedProperties'
] as const;
/** Keywords whose value is a list of schemas. */
const MANY = ['anyOf', 'oneOf', 'allOf', 'prefixItems'] as const;
/** Keywords whose value maps names to schemas. */
const MAPS = ['properties', 'patternProperties', 'dependentSchemas'] as const;

/** `node` with each schema directly inside it passed through `map`; everything else as it is. */
function mapChildren(node: Json, map: (child: Json) => Json): Json {
  const out: Json = { ...node };
  for (const k of ONE) if (isRecord(node[k])) out[k] = map(node[k] as Json);
  for (const k of MANY) if (Array.isArray(node[k])) out[k] = (node[k] as unknown[]).map((v) => (isRecord(v) ? map(v) : v));
  for (const k of MAPS)
    if (isRecord(node[k])) out[k] = Object.fromEntries(Object.entries(node[k] as Json).map(([n, v]) => [n, isRecord(v) ? map(v) : v]));
  return out;
}

function children(node: Json): Json[] {
  const out: Json[] = [];
  mapChildren(node, (c) => (out.push(c), c));
  return out;
}

/** The definition a lone reference names, or null for any other node. */
const refName = (node: Json): string | null =>
  typeof node.$ref === 'string' && node.$ref.startsWith(PREFIX) && Object.keys(node).length === 1 ? node.$ref.slice(PREFIX.length) : null;

/** Whether every reference in the schema is one this can follow, and nothing gives a reference another base. */
function followable(node: unknown): boolean {
  if (Array.isArray(node)) return node.every(followable);
  if (!isRecord(node)) return true;
  if ('$id' in node || 'definitions' in node || '$dynamicRef' in node || '$recursiveRef' in node) return false;
  // A definition named with an escape (`~1`, `%20`) is left alone: references here are matched by plain name.
  if ('$ref' in node && (typeof node.$ref !== 'string' || !node.$ref.startsWith(PREFIX) || /[/~%]/.test(node.$ref.slice(PREFIX.length))))
    return false;
  return Object.values(node).every(followable);
}

const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

/** Below this, a repeat is not worth a definition: it would only add names for the model to follow. */
const MIN_SAVING = 48;

export function shareRepeats(schema: Json): Json {
  if (!followable(schema)) return schema;
  // A definition may be a boolean schema (false: nothing is valid there), kept exactly as it is.
  const defs: Record<string, Json | boolean> = isRecord(schema[DEFS]) ? { ...(schema[DEFS] as Record<string, Json | boolean>) } : {};
  let root: Json = { ...schema };
  delete root[DEFS];
  let next = 0;
  for (;;) {
    while (Object.hasOwn(defs, `s${next}`)) next++;
    const name = `s${next}`;
    const ref = JSON.stringify({ $ref: `${PREFIX}${name}` }).length;
    const seen = new Map<string, number>();
    const count = (node: Json) => {
      if (refName(node) !== null) return;
      const key = JSON.stringify(node);
      seen.set(key, (seen.get(key) ?? 0) + 1);
      children(node).forEach(count);
    };
    // The root itself is never a definition; what repeats in a definition's body counts as in the root.
    children(root).forEach(count);
    for (const def of Object.values(defs)) if (isRecord(def)) children(def).forEach(count);
    let best: { key: string; saving: number } | null = null;
    for (const [key, uses] of seen) {
      if (uses < 2) continue;
      // Every use becomes a reference, and the body is written once more under its name.
      const saving = uses * (key.length - ref) - (key.length + name.length + 4);
      if (saving >= MIN_SAVING && (!best || saving > best.saving)) best = { key, saving };
    }
    if (!best) break;
    const key = best.key;
    const replace = (node: Json): Json => (JSON.stringify(node) === key ? { $ref: `${PREFIX}${name}` } : mapChildren(node, replace));
    for (const [k, def] of Object.entries(defs)) if (isRecord(def)) defs[k] = mapChildren(def, replace);
    defs[name] = JSON.parse(key) as Json;
    root = mapChildren(root, replace);
  }
  if (!Object.keys(defs).length) return schema;
  const shared = { ...root, [DEFS]: defs };
  return bytes(shared) < bytes(schema) ? shared : schema;
}

/** The schema with every `#/$defs/` reference written out in place again, and no `$defs`: what `shareRepeats` keeps. */
export function expandRepeats(schema: Json): Json {
  const defs = isRecord(schema[DEFS]) ? (schema[DEFS] as Record<string, Json | boolean>) : {};
  const expand = (node: Json, path: string[]): Json => {
    const name = refName(node);
    if (name === null) return mapChildren(node, (c) => expand(c, path));
    if (!Object.hasOwn(defs, name) || path.includes(name)) throw new Error(`Cannot expand ${PREFIX}${name}`);
    const def = defs[name];
    // A boolean schema stands as it is; mapChildren only ever passes objects, so the caller's slot takes it.
    return isRecord(def) ? expand(def, [...path, name]) : (def as unknown as Json);
  };
  const { [DEFS]: _defs, ...rest } = schema;
  return expand(rest, []);
}

/** Keywords whose value maps names to definitions. */
const DEF_MAPS = [DEFS, 'definitions'] as const;

/** Each value of a map of schemas through `map`; anything that is not a schema as it is. */
const mapEntries = (v: Json, map: (child: Json) => Json): Json =>
  Object.fromEntries(Object.entries(v).map(([n, s]) => [n, isRecord(s) ? map(s) : s]));

/** Schemas already stripped, by the schema itself: most tools' parameters are the same object every turn. */
const stripped = new WeakMap<Json, Json>();

/**
 * The schema with every annotation `description` left out (#5499), at any depth and in its definitions: what a model
 * on the `minimal` prompt profile is sent, which its fine-tuning taught the fields' meaning, so the words are only
 * tokens. Everything a value is checked against stays (types, enums, required, `additionalProperties`, `$defs` and
 * `$ref`, every constraint), so a schema validates exactly what it did. Only a schema's own `description` goes: a
 * property named `description`, and a `description` inside a value (`default`, `const`, `enum`, `examples`), stay.
 */
export function withoutDescriptions(schema: Json): Json {
  const hit = stripped.get(schema);
  if (hit) return hit;
  const strip = (node: Json): Json => {
    const out = mapChildren(node, strip);
    if (typeof out.description === 'string') delete out.description;
    for (const k of DEF_MAPS) if (isRecord(node[k])) out[k] = mapEntries(node[k] as Json, strip);
    // An older tuple's `items` is a list of schemas, beside its `additionalItems`; draft-07's `dependencies` maps to a
    // schema or a list of names.
    if (Array.isArray(node.items)) out.items = node.items.map((v) => (isRecord(v) ? strip(v) : v));
    for (const k of ['additionalItems', 'contentSchema']) if (isRecord(node[k])) out[k] = strip(node[k] as Json);
    if (isRecord(node.dependencies)) out.dependencies = mapEntries(node.dependencies as Json, strip);
    return out;
  };
  const out = strip(schema);
  stripped.set(schema, out);
  return out;
}

/**
 * Schemas already shared, by their JSON: a run rebuilds its tools every turn, mostly to the same schemas. Bounded, as
 * schemas made from the project (its components, its collections) change as it does.
 */
const cache = new Map<string, Json>();
const CACHE_SIZE = 256;

/** `shareRepeats`, remembered: what the cloud adapters send as a tool's parameters. */
export function wireSchema(schema: unknown): unknown {
  if (!isRecord(schema)) return schema;
  const key = JSON.stringify(schema);
  const hit = cache.get(key);
  if (hit) {
    // Most recently used last, so the oldest goes first.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const shared = shareRepeats(schema);
  cache.set(key, shared);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return shared;
}
