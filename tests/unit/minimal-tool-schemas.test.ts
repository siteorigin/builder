/**
 * Tool schemas as a model on the `minimal` prompt profile is sent them (#5499): every parameter description left out,
 * everything a value is checked against kept, so the hosted tier and fine-tuned local models validate the same calls
 * for far fewer tokens.
 */
import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import { createStarterState } from '@catalogue/starters';
import { estimateRequestTokens } from '@agent/budget';
import { minimalTool, toolsForRun } from '@agent/tools';
import { withoutDescriptions } from '@agent/wire-schema';
import type { ToolDefinition } from '@agent/types';

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** The site run's tools with the collections, components and section blocks open, as the issue measured them. */
const siteTools = (): ToolDefinition[] =>
  toolsForRun({
    state: createStarterState('business', 'Test', false),
    selection: null,
    capabilities: { toolCalling: 'native', contextWindowTokens: 400_000 },
    codeEnabled: false,
    definitionOps: false,
    collectionEntriesRequest: true,
    collectionSchemaRequest: true,
    collectionLayoutRequest: true,
    componentRequest: true
  }).tools;

/**
 * Whether `stripped` is `original` with only string `description`s taken away, at any depth: every other key, value
 * and order kept. Counts what was taken away into `removed`.
 */
function onlyDescriptionsGone(original: unknown, stripped: unknown, removed: { n: number }, path = '#'): void {
  if (Array.isArray(original)) {
    expect(Array.isArray(stripped), path).toBe(true);
    expect((stripped as unknown[]).length, path).toBe(original.length);
    original.forEach((v, i) => onlyDescriptionsGone(v, (stripped as unknown[])[i], removed, `${path}/${i}`));
    return;
  }
  if (!isRecord(original)) {
    expect(stripped, path).toEqual(original);
    return;
  }
  expect(isRecord(stripped), path).toBe(true);
  const kept = Object.keys(stripped as Json);
  const gone = Object.keys(original).filter((k) => !kept.includes(k));
  expect(
    gone.every((k) => k === 'description' && typeof original[k] === 'string'),
    `${path}: ${gone.join()}`
  ).toBe(true);
  removed.n += gone.length;
  expect(kept, path).toEqual(Object.keys(original).filter((k) => kept.includes(k)));
  for (const k of kept) onlyDescriptionsGone(original[k], (stripped as Json)[k], removed, `${path}/${k}`);
}

/** Every string `description` left in `value`, read as plain JSON apart from the literal values a schema holds. */
function leftDescriptions(value: unknown, path = '#'): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => leftDescriptions(v, `${path}/${i}`));
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([k, v]) => {
    if (['const', 'enum', 'default', 'examples'].includes(k)) return [];
    // Under `properties` a key names a field, whose value is its schema, never a string.
    return k === 'description' && typeof v === 'string' ? [`${path}/${k}`] : leftDescriptions(v, `${path}/${k}`);
  });
}

/** A value made from the schema's first choices: often valid, and a basis for invalid ones. */
function sample(schema: unknown, root: Json, depth = 0): unknown {
  if (!isRecord(schema) || depth > 12) return null;
  if (typeof schema.$ref === 'string') {
    const name = schema.$ref.replace(/^#\/(\$defs|definitions)\//, '');
    const defs = (root.$defs ?? root.definitions) as Json | undefined;
    return sample(defs?.[name], root, depth + 1);
  }
  if ('const' in schema) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  for (const k of ['anyOf', 'oneOf', 'allOf'])
    if (Array.isArray(schema[k]) && (schema[k] as unknown[]).length) return sample((schema[k] as unknown[])[0], root, depth + 1);
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  switch (type) {
    case 'object': {
      const props = (schema.properties ?? {}) as Json;
      const required = (schema.required ?? []) as string[];
      return Object.fromEntries(required.map((k) => [k, sample(props[k], root, depth + 1)]));
    }
    case 'array':
      return schema.minItems ? [sample(schema.items, root, depth + 1)] : [];
    case 'string':
      return 'x'.repeat(Number(schema.minLength ?? 1));
    case 'integer':
    case 'number':
      return Number(schema.minimum ?? 1);
    case 'boolean':
      return true;
    case 'null':
      return null;
    default:
      return {};
  }
}

describe('a minimal-profile tool schema (#5499)', () => {
  it('keeps paging and layout instructions usable with no parameter descriptions, within the compact page budget', () => {
    const tools = siteTools().map(minimalTool);
    const read = tools.find((t) => t.name === 'read_project')!.description;
    const layout = tools.find((t) => t.name === 'inspect_layout')!.description;
    for (const word of ['pageIndex', 'pageQuery', 'nextOffset', 'catalogue', 'alone']) expect(read).toContain(word);
    for (const word of ['address', 'archive', 'width', 'refs', 'report.targets']) expect(layout).toContain(word);
    expect(read.length + layout.length).toBeLessThan(500);
  });

  it('leaves out every schema description, at any depth and in definitions, and nothing a value is checked against', () => {
    const schema = {
      type: 'object',
      description: 'The arguments.',
      properties: {
        // A property named description is a field, not an annotation: it stays, with its own words gone.
        description: { type: 'string', maxLength: 160, description: 'The meta description.' },
        mode: { type: 'string', enum: ['a', 'b'], description: 'Which mode.', default: 'a' },
        meta: { type: 'object', const: { description: 'a value, not an annotation' } },
        list: {
          type: 'array',
          description: 'Items.',
          items: {
            anyOf: [
              { $ref: '#/$defs/owner', description: 'An owner.' },
              { type: 'null', description: 'None.' }
            ]
          },
          examples: [[{ description: 'kept' }]]
        },
        extra: { type: 'object', additionalProperties: { type: 'number', minimum: 0, description: 'A count.' } },
        tuple: { type: 'array', prefixItems: [{ type: 'string', description: 'First.' }], items: false }
      },
      required: ['description', 'mode'],
      additionalProperties: false,
      $defs: {
        owner: {
          type: 'object',
          description: 'Where it lives.',
          properties: { kind: { type: 'string', enum: ['page', 'shell'], description: 'Page or shell.' } },
          required: ['kind'],
          additionalProperties: false
        }
      }
    };
    const before = structuredClone(schema);
    const stripped = withoutDescriptions(schema);
    expect(stripped).toEqual({
      type: 'object',
      properties: {
        description: { type: 'string', maxLength: 160 },
        mode: { type: 'string', enum: ['a', 'b'], default: 'a' },
        meta: { type: 'object', const: { description: 'a value, not an annotation' } },
        list: {
          type: 'array',
          items: { anyOf: [{ $ref: '#/$defs/owner' }, { type: 'null' }] },
          examples: [[{ description: 'kept' }]]
        },
        extra: { type: 'object', additionalProperties: { type: 'number', minimum: 0 } },
        tuple: { type: 'array', prefixItems: [{ type: 'string' }], items: false }
      },
      required: ['description', 'mode'],
      additionalProperties: false,
      $defs: {
        owner: {
          type: 'object',
          properties: { kind: { type: 'string', enum: ['page', 'shell'] } },
          required: ['kind'],
          additionalProperties: false
        }
      }
    });
    // The tool's own schema is never changed: the full profile and a teacher are sent it as it is.
    expect(schema).toEqual(before);
    // The same every time, so a provider's cache and a recorded student request see the same bytes.
    expect(JSON.stringify(withoutDescriptions(structuredClone(schema)))).toBe(JSON.stringify(stripped));
    expect(withoutDescriptions(stripped)).toEqual(stripped);
  });

  it("reaches an older schema's tuples, dependencies and old-style definitions too", () => {
    const d = (type: string) => ({ type, description: 'Words.' });
    expect(
      withoutDescriptions({
        type: 'array',
        items: [d('string'), d('number')],
        additionalItems: d('boolean'),
        dependencies: { a: d('object'), b: ['c'] },
        definitions: { x: d('null') },
        contentSchema: d('object')
      })
    ).toEqual({
      type: 'array',
      items: [{ type: 'string' }, { type: 'number' }],
      additionalItems: { type: 'boolean' },
      dependencies: { a: { type: 'object' }, b: ['c'] },
      definitions: { x: { type: 'null' } },
      contentSchema: { type: 'object' }
    });
  });

  it('takes only descriptions from every site tool, which validate exactly the arguments they did', () => {
    const ajv = new Ajv2020({ strict: false, allErrors: false, logger: false, validateFormats: false });
    const probes: unknown[] = [null, {}, [], 'x', 1, true, { unknown: 1 }];
    const tools = siteTools();
    expect(tools.length).toBeGreaterThan(20);
    let removed = 0;
    for (const tool of tools) {
      const stripped = withoutDescriptions(tool.parameters);
      const count = { n: 0 };
      onlyDescriptionsGone(tool.parameters, stripped, count, tool.name);
      removed += count.n;
      const [full, lean] = [ajv.compile(tool.parameters), ajv.compile(stripped)];
      const base = sample(tool.parameters, tool.parameters);
      const values = [...probes, base];
      // Each required argument left out, and each given the wrong type.
      if (isRecord(base))
        for (const k of Object.keys(base)) {
          const { [k]: _gone, ...rest } = base;
          values.push(rest, { ...base, [k]: { wrong: [1] } });
        }
      for (const v of values) expect(lean(v), `${tool.name} ${JSON.stringify(v)}`).toBe(full(v));
      // The sample is valid, so the check covers acceptance as well as refusal.
      expect(full(base), tool.name).toBe(true);
      expect(leftDescriptions(stripped), tool.name).toEqual([]);
    }
    expect(removed).toBeGreaterThan(100);
    // A field named description is still checked as it was.
    const seo = tools.find((t) => t.name === 'update_site_seo')!;
    const [full, lean] = [ajv.compile(seo.parameters), ajv.compile(withoutDescriptions(seo.parameters))];
    for (const v of [{ description: 'An accounting firm in Leeds.' }, { description: 42 }]) expect(lean(v)).toBe(full(v));
    expect(full({ description: 42 })).toBe(false);
    expect(Object.keys((withoutDescriptions(seo.parameters).properties ?? {}) as object)).toContain('description');
  });

  it('sends the key tools in far fewer tokens, natively and with repeats shared, as the budget counts them', () => {
    const tools = siteTools();
    const lean = tools.map(minimalTool);
    const tokens = (ts: ToolDefinition[], shared = false) => estimateRequestTokens('', ts, [], false, shared);
    for (const name of ['define_collection', 'edit_collection_layout', 'upsert_collection_entry', 'update_site_seo', 'update_site_brand']) {
      const i = tools.findIndex((t) => t.name === name);
      expect(i, name).toBeGreaterThanOrEqual(0);
      // The same description either way, so only the parameters differ.
      const [full, small] = [{ ...tools[i], description: lean[i].description }, lean[i]];
      expect(tokens([small]), name).toBeLessThan(tokens([full]) * 0.8);
    }
    const withBriefs = tools.map((t) => ({ ...t, description: t.brief || t.description }));
    for (const shared of [false, true]) expect(tokens(lean, shared)).toBeLessThan(tokens(withBriefs, shared) * 0.75);
  });

  it('keeps a tool its brief for a description only when the brief has words, and the same name', () => {
    const tool: ToolDefinition = {
      name: 'read_thing',
      description: 'Reads a thing in full.',
      brief: '',
      parameters: { type: 'object', properties: { id: { type: 'string', description: 'Its ID.' } }, required: ['id'] }
    };
    expect(minimalTool(tool)).toEqual({
      ...tool,
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
    });
    expect(minimalTool({ ...tool, brief: 'A thing.' }).description).toBe('A thing.');
  });
});
