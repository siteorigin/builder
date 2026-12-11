import { z } from 'zod';

/**
 * A fixed argument schema as JSON Schema, without its `$schema` line, converted once: the tools are built again for every
 * step of every run, and several times a step to see which groups a run could still ask for (orchestrator.ts), so
 * converting the same schemas each time was most of what building them cost. Each call gets its own copy, which the
 * caller may change. Only for schemas made once (a module's constants): one built for the run converts as it is.
 */
export function fixedJsonSchema(schema: z.ZodType, options: Parameters<typeof z.toJSONSchema>[1]): Record<string, unknown> {
  const key = JSON.stringify(options ?? {});
  let byOptions = converted.get(schema);
  if (!byOptions) converted.set(schema, (byOptions = new Map()));
  let json = byOptions.get(key);
  if (!json) {
    json = z.toJSONSchema(schema, options) as Record<string, unknown>;
    delete json.$schema;
    byOptions.set(key, json);
  }
  return structuredClone(json);
}

const converted = new WeakMap<z.ZodType, Map<string, Record<string, unknown>>>();
