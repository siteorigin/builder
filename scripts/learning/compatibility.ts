/**
 * A read-only check against the checkout that runs the batch. Export already validates a call
 * against its recorded offer. Would today's argument parser still accept its supervised calls?
 * This cannot check rendered behavior, permissions, prerequisite repairs or state-dependent offers.
 */
import type { ZodType } from 'zod';
import { READ_HELP, SECTION_ARGS, SEARCH_ARGS } from '@agent/help-tools';
import { FIND_PROJECTS_ARGS } from '../../src/main/startup-project-tool.ts';
import { canonicalJson } from '@catalogue/starter-mark';
import { sha256Hex } from '@shared/sha256';
import { fixedJsonSchema } from '@agent/schema-cache';
import { withoutDescriptions } from '@agent/wire-schema';
import { decodeToolArgs, TOOL_ARGS, type ToolName } from '@agent/tool-args';
import { STARTUP_DESIGN_TOOLS, SEARCH_DESIGNS_ARGS, READ_DESIGN_ARGS, RECOMMEND_DESIGNS_ARGS } from '@agent/startup-design-tools';
import { GROUP_TOOLS, TOOL_GROUPS } from '@agent/tool-groups';
import type { TrajectoryExample, TrajectoryTurn } from '@agent/learning-export';

const finder = [...STARTUP_DESIGN_TOOLS, 'find_projects'] as const;
const discovery = {
  search_builder_help: SEARCH_ARGS,
  read_builder_help: SECTION_ARGS,
  find_projects: FIND_PROJECTS_ARGS,
  search_designs: SEARCH_DESIGNS_ARGS,
  read_design: READ_DESIGN_ARGS,
  recommend_designs: RECOMMEND_DESIGNS_ARGS
};

type Track = {
  meta: Pick<TrajectoryExample['meta'], 'conversationId' | 'runId'> & { toolMode?: string };
  turns: Pick<TrajectoryTurn, 'requestIndex' | 'messageIndex' | 'lossWeight' | 'tools'>[];
  toolSets: TrajectoryExample['toolSets'];
  messages: TrajectoryExample['messages'];
};

/** Fixed argument shapes and group membership. Excludes descriptions and data-dependent menus. */
export function toolContractDigest() {
  const inputs = Object.fromEntries(
    Object.entries({
      ...TOOL_ARGS,
      ...Object.fromEntries(finder.map((name) => [`welcome.${name}`, discovery[name]]))
    }).map(([name, schema]) => [name, withoutDescriptions(fixedJsonSchema(schema, { io: 'input', unrepresentable: 'any', reused: 'ref' }))])
  );
  return 'sha256:' + sha256Hex(canonicalJson({ inputs, groups: GROUP_TOOLS }));
}

/** An optional property that disappeared may parse successfully while losing the intended edit. */
function ignoredKey(sent: unknown, parsed: unknown): string | undefined {
  if (!sent || !parsed || typeof sent !== 'object' || typeof parsed !== 'object') return;
  for (const [key, value] of Object.entries(sent)) {
    if (!Object.hasOwn(parsed, key)) return key;
    const nested = ignoredKey(value, (parsed as Record<string, unknown>)[key]);
    if (nested !== undefined) return key + '.' + nested;
  }
}

/**
 * With Studio Help, the editor routes a section read to the manual before its project-topic
 * parser runs. Both strict shapes are already in the contract. Look at this turn's offer,
 * since an editor with project topics alone cannot read a manual section.
 */
function readsSection(name: string, args: unknown, menu: TrajectoryExample['tools']) {
  if (name !== READ_HELP || !args || typeof args !== 'object' || !Object.hasOwn(args, 'section')) return false;
  const parameters = menu.find((tool) => tool.function.name === name)?.function.parameters;
  if (!parameters || typeof parameters !== 'object' || !('properties' in parameters)) return false;
  const fields = parameters.properties;
  return !!fields && typeof fields === 'object' && Object.hasOwn(fields, 'section');
}

function inspect(name: string, args: unknown, welcome: boolean, menu: TrajectoryExample['tools']) {
  if (welcome ? !Object.hasOwn(discovery, name) : !Object.hasOwn(TOOL_ARGS, name)) return { reason: 'unknown_tool' };
  const decoded = welcome ? args : decodeToolArgs(name, args);
  const schema: ZodType = welcome
    ? discovery[name as keyof typeof discovery]
    : readsSection(name, args, menu)
      ? SECTION_ARGS
      : TOOL_ARGS[name as ToolName];
  const r = schema.safeParse(decoded);
  if (!r.success) return { reason: 'invalid_arguments', path: r.error.issues[0]?.path.join('.') };
  if (name === 'request_tools' && (r.data as { groups: string[] }).groups.some((g) => !(TOOL_GROUPS as readonly string[]).includes(g)))
    return { reason: 'unknown_group', path: 'groups' };
  const path = ignoredKey(decoded, r.data);
  if (path !== undefined) return { reason: 'ignored_field', path };
  // Historical Welcome recordings could offer Help. Preserve parser
  // diagnostics above while reporting the hosted finder's narrower tool menu.
  if (welcome && !finder.some((t) => t === name)) return { reason: 'unavailable_in_finder' };
}

export function compatibilitySummary(tracks: readonly Track[]) {
  const issues: { runId: string; conversationId: string; requestIndex: number; tool: string; reason: string; path?: string }[] = [];
  let compatibleTrajectories = 0;
  let calls = 0;
  let turns = 0;
  for (const t of tracks) {
    const prior = issues.length;
    for (const step of t.turns) {
      if (!step.lossWeight) continue;
      const m = t.messages[step.messageIndex];
      if (m?.role !== 'assistant') throw new Error('Every supervised turn must identify an assistant message.');
      turns++;
      for (const { function: fn } of m.tool_calls ?? []) {
        calls++;
        const problem = inspect(fn.name, fn.arguments, t.meta.toolMode === 'welcome', t.toolSets[step.tools]);
        if (problem)
          issues.push({
            runId: t.meta.runId,
            conversationId: t.meta.conversationId,
            requestIndex: step.requestIndex,
            tool: fn.name,
            ...problem
          });
      }
    }
    if (issues.length === prior) compatibleTrajectories++;
  }
  return { trajectories: tracks.length, compatibleTrajectories, turns, calls, compatibleCalls: calls - issues.length, issues };
}
