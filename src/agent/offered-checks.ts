/**
 * A call checked against the tools its own step offered, before a request_tools beside it can change them.
 */
import type { ToolDefinition } from './types';
import { offeredGroups, type ToolGroup } from './tool-groups';
import { offeredOperationTypes } from './tool-disclosure';
import { decodeToolArgs } from './tool-args';
import type { RunTools } from './run-tools';

/** Native callers can guess a page setting that the current step has not offered. Check this step's
 * actual schema. All the usual component, field and ownership checks still run in the page builder. */
export function pageOutside(tools: readonly ToolDefinition[], rawArgs: string): string | null {
  const groups = offeredGroups(tools.find((t) => t.name === 'request_tools'));
  if (!groups.some((g) => g === 'page_options' || g === 'section_details' || g === 'section_blocks')) return null;
  let input: unknown;
  try {
    input = decodeToolArgs('upsert_page_with_sections', JSON.parse(rawArgs));
  } catch {
    return null;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  type Shape = { properties?: { componentId?: { enum?: string[] }; props?: { properties?: Record<string, unknown> } }; oneOf?: Shape[] };
  const fields = tools.find((t) => t.name === 'upsert_page_with_sections')?.parameters.properties as
    { sections?: { items: Shape } } | undefined;
  if (!fields) return null;
  const need = (group: ToolGroup) =>
    `Nothing was applied. First call request_tools with groups ["${group}"]. Build the page on the next step.`;
  if (groups.includes('page_options') && Object.keys(input).some((k) => !Object.hasOwn(fields, k))) return need('page_options');
  const { sections } = input as { sections?: unknown };
  if (!Array.isArray(sections)) return null;
  for (const section of sections) {
    if (typeof section?.componentId !== 'string') continue;
    if (groups.includes('section_blocks') && section.slots) return need('section_blocks');
    if (!groups.includes('section_details')) continue;
    const items = fields.sections?.items;
    if (!items) continue;
    const branch = (items.oneOf ?? [items]).find((b) => b.properties?.componentId?.enum?.includes(section.componentId));
    if (!branch || section.packId) return need('section_details');
    const props = branch.properties?.props?.properties;
    if (props && section.props && Object.keys(section.props).some((k) => !Object.hasOwn(props, k))) return need('section_details');
  }
  return null;
}

/**
 * Check the operations offered on this step, before a request_tools in the same response can change them.
 * On a focused site run only the code creation tool needs this check (#4920). Content mode has its own refusals.
 */
export function operationsOutside(
  tool: ToolDefinition | undefined,
  rawArgs: string,
  menu?: readonly ToolGroup[],
  operationGroups?: RunTools['operationGroups']
): string | null {
  const types = offeredOperationTypes(tool);
  if (!menu && (types.length !== 1 || types[0] !== 'component.createCode')) return null;
  let ops: unknown;
  try {
    ops = (decodeToolArgs('apply_operations', JSON.parse(rawArgs)) as { operations?: unknown } | null)?.operations;
  } catch {
    return null;
  }
  if (!Array.isArray(ops)) return null;
  const other = ops
    .map((op) => (op as { type?: unknown } | null)?.type)
    .find((t): t is string => typeof t === 'string' && !types.includes(t));
  if (other && menu) {
    const group = operationGroups?.[other];
    return group && menu.includes(group)
      ? `Nothing was applied. For ${other}, first call request_tools with groups ["${group}"]. Send the batch in the next step.`
      : `${other} is not offered here. Nothing was applied. Stay within allowedScope and use the tools provided.`;
  }
  return other
    ? `apply_operations here takes only ${types.join(', ')}, not ${other}. Nothing was changed: make that change with the other tools this request has.`
    : null;
}
