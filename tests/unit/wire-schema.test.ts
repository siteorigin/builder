import { describe, expect, it } from 'vitest';
import { expandRepeats, shareRepeats, wireSchema } from '@agent/wire-schema';
import { toolDefinitions } from '@agent/tools';
import { managedComponentSchema } from '@agent/managed-component';

const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

describe('a tool schema as the cloud providers are sent it (#2072)', () => {
  const owner = { type: 'object', properties: { kind: { type: 'string', enum: ['page', 'shell', 'component'], description: 'A page, the shared shell, or a component design.' }, id: { type: 'string' } }, required: ['kind', 'id'], additionalProperties: false };
  const variant = (type: string) => ({ type: 'object', properties: { type: { type: 'string', const: type }, owner }, required: ['type', 'owner'] });

  it('writes a shape repeated across oneOf branches once, and gives back exactly the input when written out', () => {
    const schema = { type: 'object', properties: { operations: { type: 'array', items: { oneOf: ['a', 'b', 'c', 'd'].map(variant) } } } };
    const shared = shareRepeats(schema);
    expect(size(shared)).toBeLessThan(size(schema));
    expect(JSON.stringify(shared).match(/A page, the shared shell/g)).toHaveLength(1);
    expect(shared.$defs).toBeDefined();
    expect(expandRepeats(shared)).toEqual(schema);
  });

  it('keeps the definitions a schema already has, and their references', () => {
    const schema = { type: 'object', properties: { a: { $ref: '#/$defs/owner' }, list: { type: 'array', items: { anyOf: ['x', 'y', 'z'].map(variant) } } }, $defs: { owner } };
    const shared = shareRepeats(schema);
    expect((shared.$defs as Record<string, unknown>).owner).toBeDefined();
    expect(expandRepeats(shared)).toEqual(expandRepeats(schema));
  });

  it('sends a schema it cannot follow, or with nothing worth sharing, as it is', () => {
    const elsewhere = { type: 'object', properties: { a: { $ref: '#/properties/b' }, b: owner, c: owner, d: owner } };
    expect(shareRepeats(elsewhere)).toBe(elsewhere);
    const based = { $id: 'https://example.com/s', type: 'object', properties: { b: owner, c: owner, d: owner } };
    expect(shareRepeats(based)).toBe(based);
    const plain = { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } } };
    expect(shareRepeats(plain)).toBe(plain);
  });

  it('loses nothing of any tool the app offers, and makes the operations much smaller', () => {
    const tools = [...toolDefinitions({ codeEnabled: true, definitionOps: true }), { name: 'upsert_managed_component', parameters: managedComponentSchema() }];
    for (const t of tools) {
      const shared = shareRepeats(t.parameters as Record<string, unknown>);
      expect(expandRepeats(shared), t.name).toEqual(expandRepeats(t.parameters as Record<string, unknown>));
      expect(size(shared), t.name).toBeLessThanOrEqual(size(t.parameters));
    }
    const ops = tools.find((t) => t.name === 'apply_operations')!.parameters;
    expect(size(shareRepeats(ops as Record<string, unknown>))).toBeLessThan(size(ops) * 0.9);
  });

  it('remembers a schema it has shared, so every turn of a run sends the same bytes without the work', () => {
    const schema = { type: 'object', properties: { operations: { type: 'array', items: { oneOf: ['a', 'b', 'c'].map(variant) } } } };
    const first = wireSchema(schema);
    expect(wireSchema(structuredClone(schema))).toBe(first);
    expect(wireSchema('not a schema')).toBe('not a schema');
  });
});
