/**
 * A code component's `shownWhen` (ComponentDefinition.shownWhen, docs/themes.md): by the path of text its markup marks
 * for typing over, the conditions that text shows under where having words is not enough, for Find and Replace and
 * Project health (generator/checks.ts markedText). Each path is a property, `object.field` or `list.field` its markup
 * can mark; each condition names the component's own variant options, parts and values, a list's fields only in the
 * marked text's own list.
 */
import type { ComponentDefinition, PropSchema } from './types';
import { codeTextField, parseCodeTextPath } from './code-text';

const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.hasOwn(map, key) ? map[key] : undefined);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string');
const CONDITIONS = new Set(['variant', 'has', 'lacks', 'parts']);

/** Why `path`, tested by a condition on the marked text `marked`, names no value of the component, or null when it names one. */
function valueProblem(properties: Record<string, PropSchema>, marked: { prop: string; field?: string }, path: string): string | null {
  const [prop, field, ...rest] = path.split('.');
  const schema = own(properties, prop);
  if (rest.length || !schema) return `“${path.slice(0, 80)}” is not one of the component’s properties.`;
  if (field === undefined) return null;
  if (schema.type === 'object') return own(schema.fields, field) ? null : `“${prop}” has no “${field.slice(0, 60)}” field.`;
  if (schema.type !== 'list') return `“${prop}” is not a list or an object, so it has no “${field.slice(0, 60)}” field.`;
  if (prop !== marked.prop || marked.field === undefined) return `“${path.slice(0, 80)}” is a field of a list the text is not shown in.`;
  return own(schema.fields, field) ? null : `“${prop}” items have no “${field.slice(0, 60)}” field.`;
}

/** Every problem with a definition's `shownWhen`, as written, before anything reads it. */
export function shownWhenProblems(
  def: Pick<ComponentDefinition, 'kind' | 'properties' | 'parts' | 'variantAxes'> & { shownWhen?: unknown }
): string[] {
  const declared = def.shownWhen;
  if (declared === undefined) return [];
  if (def.kind !== 'code') return ['only a code component declares shownWhen; a managed design’s own conditions say when its text shows.'];
  if (!isRecord(declared)) return ['shownWhen must map marked text paths to the conditions each shows under.'];
  const out: string[] = [];
  for (const [path, value] of Object.entries(declared)) {
    const marked = parseCodeTextPath(path);
    const text = marked ? codeTextField(def.properties, marked) : null;
    if (!marked || !text || 'problem' in text) {
      out.push(
        `shownWhen: “${path.slice(0, 80)}” names no text the component’s markup can mark${text && 'problem' in text ? `: ${text.problem}` : '.'}`
      );
      continue;
    }
    const alternatives = Array.isArray(value) ? value : [value];
    if (!alternatives.length || alternatives.length > 10)
      out.push(`shownWhen: “${path}” gives ${alternatives.length ? 'more than 10' : 'no'} sets of conditions.`);
    for (const w of alternatives) {
      if (!isRecord(w) || !Object.keys(w).length || Object.keys(w).some((k) => !CONDITIONS.has(k))) {
        out.push(`shownWhen: “${path}” has a set of conditions that is not variant, has, lacks and parts.`);
        continue;
      }
      if (w.variant !== undefined) {
        if (!isRecord(w.variant) || !Object.keys(w.variant).length) out.push(`shownWhen: “${path}” names no variant options.`);
        else
          for (const [axis, options] of Object.entries(w.variant)) {
            const a = own(def.variantAxes, axis);
            if (!a) out.push(`shownWhen: “${path}” names the variant “${axis.slice(0, 60)}”, which the component does not have.`);
            else if (!strings(options) || options.some((o) => !Object.hasOwn(a.options, o)))
              out.push(`shownWhen: “${path}” names options the ${axis} variant does not have.`);
          }
      }
      for (const key of ['has', 'lacks'] as const) {
        if (w[key] === undefined) continue;
        if (!strings(w[key])) out.push(`shownWhen: “${path}” ${key} must be a list of property paths.`);
        else
          for (const p of w[key]) {
            const problem = valueProblem(def.properties, marked, p);
            if (problem) out.push(`shownWhen: “${path}” ${key}: ${problem}`);
          }
      }
      if (w.parts !== undefined) {
        if (!Array.isArray(w.parts) || !w.parts.length || !w.parts.every(strings))
          out.push(`shownWhen: “${path}” parts must be a list of part paths.`);
        else
          for (const part of (w.parts as string[][]).flat())
            if (!own(def.parts, part))
              out.push(`shownWhen: “${path}” names the part “${part.slice(0, 60)}”, which the component does not have.`);
      }
    }
  }
  return out;
}
