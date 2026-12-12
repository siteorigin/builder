/**
 * Newer theme versions of the components a project installed, as the assistant sees and takes them (#692).
 *
 * A project keeps its own copy of every theme component it uses, so a property or option the theme added later is
 * missing from an older project until that copy is updated. The assistant reads each installed definition as it is,
 * and beside it what the theme's newer version adds and whether this project can take it (`themeUpdates`), so it
 * never calls something impossible that an update allows. `update_theme_component` updates one definition at a time,
 * through the same validated `theme.refresh` the Project health panel sends: in the run's history, its turn report and
 * its undo, and limited by the run's scope (see scope.ts).
 */
import { z } from 'zod';
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { listThemes, packsGeneration } from '@catalogue/index';
import { themeUpdates, themeVersionOf, type ThemeReleaseUpdate, type ThemeUpdates } from '@engine/theme-updates';
import { themeUpdateChanges, type ThemeUpdateChanges } from '@engine/theme-update-changes';
import { definitionHash } from '@shared/definition-hash';
import type { ApplyContext } from '@engine/apply-types';
import { getTree, instancesOf, subtreeIds } from '@engine/tree';
import { componentDetail } from './context';
import type { ToolDefinition } from './types';
import type { ToolHost, ToolOutcome } from './tools';
import { applyFailure, toolError } from './result';

/**
 * The project's theme updates, worked out once per project state and loaded packs: a committed state is never changed
 * in place, a state no run holds any more is let go with it, and a theme installed or reloaded may bring new versions.
 */
const memo = new WeakMap<ProjectState, { packs: number; updates: ThemeUpdates }>();
export function themeUpdatesOf(state: ProjectState): ThemeUpdates {
  const packs = packsGeneration();
  let m = memo.get(state);
  if (m?.packs !== packs) memo.set(state, (m = { packs, updates: themeUpdates(state, codeReader) }));
  return m.updates;
}

let codeReader: ApplyContext['codeNames'];
/**
 * How code versions are read (the main process's code check), so the updates offered here judge what their code
 * shows as Project health does. Without it, code is not judged.
 */
export function readThemeCodeWith(reader: ApplyContext['codeNames']): void {
  codeReader = reader;
}

/** How code versions are read now, for a check of a batch the session will apply as it reads them. */
export function themeCodeReader(): ApplyContext['codeNames'] {
  return codeReader;
}

/**
 * The current version of an installed theme definition, when it differs from the project's copy: from the release it
 * came from, which may be another installed theme than the site's, as Project health finds it.
 */
function newerVersion(state: ProjectState, def: ComponentDefinition): ComponentDefinition | undefined {
  if (def.owner !== 'theme') return undefined;
  const u = themeUpdatesOf(state);
  // A definition placed from a later release than the theme installed now has no newer version here, only an older one.
  // One of the site's own theme's has it with the newer release of the theme (#5353), when that release ships it.
  const listed = (k: { id: string; newer?: true }) => k.id === def.id && !k.newer;
  const kept = [...u.kept, ...(u.release?.kept ?? [])];
  if (!u.available.some(listed) && !u.release?.available.some(listed) && !kept.some(listed)) return undefined;
  return themeVersionOf(def)?.next;
}

/**
 * Why one of the site's own theme's components takes its newer version only with the newer release of the theme
 * (#5353), when that is so: offered as a whole, by update_theme_release, which a whole-site run has.
 */
function withRelease(state: ProjectState, id: string): string | undefined {
  const r = themeUpdatesOf(state).release;
  if (!r) return undefined;
  if (r.available.some((u) => u.id === id))
    return `It comes with ${r.name} ${r.version}, a newer release of the site's theme, which the site hasn't moved to: update_theme_release moves the whole site onto it, this component included, when the user wants that.`;
  return r.kept.find((k) => k.id === id)?.reason;
}

/** The changes as short lines, for a list of every update: "ctaStyle (Action style): Filled button | Outlined button". */
function changeLines(c: ThemeUpdateChanges): string[] {
  const options = (o: unknown) => (o && typeof o === 'object' ? `: ${Object.values(o as Record<string, string>).join(' | ')}` : '');
  return [
    ...Object.entries(c.properties ?? {}).map(
      ([p, s]) => `property ${p} (${(s as { label: string }).label})${options((s as { options?: unknown }).options)}`
    ),
    ...Object.entries(c.options ?? {}).map(([p, o]) => `${p} options${options(o)}`),
    ...Object.entries(c.fields ?? {}).map(
      ([f, s]) => `field ${f} (${(s as { label: string }).label})${options((s as { options?: unknown }).options)}`
    ),
    ...Object.entries(c.parts ?? {}).map(([k, label]) => `part ${k} (${label})`),
    ...Object.entries(c.styleControls ?? {}).map(([k, list]) => `${k} part styles: ${list.join(', ')}`),
    ...Object.entries(c.variants ?? {}).map(([axis, o]) => `${axis} variants${options(o)}`),
    ...Object.entries(c.slots ?? {}).map(([slot, label]) => `slot ${slot} (${label})`)
  ];
}

const AVAILABLE_NOTE =
  'The theme has a newer version of this component than the project has installed. What is described here is the installed version; newVersionAdds is what the newer one adds. When the request needs any of it, call update_theme_component with this definitionId, then make the change the user asked for. If that tool does not offer this component, this request cannot update it: tell the user what the newer version adds, and that selecting the component (or allowing a wider change) lets you update it. Never say the component cannot do it.';
const CONTRACT_SAME = 'The newer version changes only its design or code: it adds nothing to set.';
const heldNote = (reason: string) =>
  `The theme has a newer version of this component (newVersionAdds), but this project cannot take it: ${reason} If the request needs what it adds, tell the user the newer version has it and why it cannot be applied here, and offer another way to get close with what the installed version has. Never say the feature does not exist.`;

export interface ThemeUpdateNote {
  status: 'available' | 'held';
  heldBecause?: string;
  /** What the newer version adds, or null when it changes only its design or code. */
  newVersionAdds: ThemeUpdateChanges | null;
  contract?: string;
  note: string;
}

/**
 * What the assistant reads beside an installed theme definition the theme has a newer version of: whether this project
 * can take it, why not when it cannot, and what it adds. Undefined for a current definition or a project's own.
 */
export function themeUpdateNote(state: ProjectState, def: ComponentDefinition | undefined): ThemeUpdateNote | undefined {
  if (!def) return undefined;
  const next = newerVersion(state, def);
  if (!next) return undefined;
  const adds = themeUpdateChanges(def, next);
  const reason = withRelease(state, def.id) ?? themeUpdatesOf(state).kept.find((k) => k.id === def.id)?.reason;
  const changes = Object.keys(adds).length ? { newVersionAdds: adds } : { newVersionAdds: null, contract: CONTRACT_SAME };
  return reason !== undefined
    ? { status: 'held', heldBecause: reason, ...changes, note: heldNote(reason) }
    : { status: 'available', ...changes, note: AVAILABLE_NOTE };
}

/** Characters of a held reason the list of every update shows: read_component shows it whole. */
const REASON_CHARS = 300;
const clip = (s: string) => (s.length > REASON_CHARS ? `${s.slice(0, REASON_CHARS - 1)}…` : s);

/** Most changes one entry of the list of every update names; read_component shows them all. */
const LINES = 6;
/** Most entries each list names: the rest are counted. */
const ENTRIES = 12;

/**
 * Every installed theme definition the theme has a newer version of, for the project summary: those this project can
 * take, each with what it adds, and those it keeps, with why. `only` narrows it to some definitions (a page's).
 * Undefined when there are none.
 */
export function themeUpdatesSummary(state: ProjectState, only?: (definitionId: string) => boolean): Record<string, unknown> | undefined {
  const u = themeUpdatesOf(state);
  const wanted = (id: string) => (!only || only(id)) && Object.hasOwn(state.components, id);
  const available = u.available.filter((a) => wanted(a.id));
  // One placed from a later release than the theme installed now has no update here, only an older copy.
  const held = u.kept.filter((k) => wanted(k.id) && !k.newer);
  // The newer release of the site's own theme (#5353): the site's styles and the theme's components move with it.
  const release = u.release && !only ? releaseSummary(u.release) : undefined;
  if (!available.length && !held.length && !release) return undefined;
  // What each adds to set, when it adds anything: a version that only changes its design adds nothing to ask for.
  const adds = (id: string) => {
    const next = newerVersion(state, state.components[id]);
    const lines = next ? changeLines(themeUpdateChanges(state.components[id], next)) : [];
    if (!lines.length) return {};
    return {
      adds: lines.length > LINES ? [...lines.slice(0, LINES), `and ${lines.length - LINES} more (read_component shows them)`] : lines
    };
  };
  // A long list is cut, saying how many more there are: read_component names any component's update.
  const cut = <T>(list: T[]) => (list.length > ENTRIES ? { list: list.slice(0, ENTRIES), more: list.length - ENTRIES } : { list, more: 0 });
  const a = cut(available);
  const h = cut(held);
  return {
    note: 'Installed theme components the theme has a newer version of. available: update_theme_component brings one up to date when a request needs what it adds (a component it does not offer is outside what this request may update: say so, and that selecting it or allowing a wider change lets you). held: this project cannot take it, for the reason given.',
    ...(a.list.length ? { available: a.list.map((u) => ({ definitionId: u.id, name: u.name, ...adds(u.id) })) } : {}),
    ...(a.more ? { moreAvailable: a.more } : {}),
    ...(h.list.length ? { held: h.list.map((k) => ({ definitionId: k.id, name: k.name, reason: clip(k.reason), ...adds(k.id) })) } : {}),
    ...(h.more ? { moreHeld: h.more } : {}),
    ...(release ? { release } : {})
  };
}

/** The newer release of the site's theme, as the project summary names it (themeUpdatesSummary). */
function releaseSummary(r: ThemeReleaseUpdate): Record<string, unknown> {
  const { stylesheet, tokens, fonts, motion } = r.styling;
  const held = r.kept.slice(0, ENTRIES);
  return {
    note: `A newer release of the site's theme is installed: the site keeps the look of ${r.from} until it moves. update_theme_release moves the whole site onto it in one step the user can undo: the theme's base stylesheet, style defaults, fonts and motion defaults, and the theme components that can take its version. Use it only when the user asks to update the site's theme, or a request needs what the release brings and they agree to the whole site changing.`,
    name: r.name,
    uses: r.from,
    version: r.version,
    changes: {
      ...(stylesheet ? { baseStylesheet: true } : {}),
      ...(tokens.length ? { styleDefaults: tokens.slice(0, ENTRIES) } : {}),
      ...(fonts.added.length ? { fontsAdded: fonts.added } : {}),
      ...(fonts.removed.length ? { fontsRemoved: fonts.removed } : {}),
      ...(motion ? { defaultMotion: true } : {})
    },
    componentsUpdated: r.available.length,
    ...(held.length ? { componentsHeld: held.map((k) => ({ definitionId: k.id, name: k.name, reason: clip(k.reason) })) } : {}),
    ...(r.kept.length > held.length ? { moreHeld: r.kept.length - held.length } : {}),
    ...(r.blocked.length ? { blockedBecause: r.blocked } : {})
  };
}

export const UPDATE_THEME_COMPONENT_ARGS = z.object({
  definitionId: z
    .string()
    .describe('The installed theme component to update, as the project summary, read_component or the selection names it.')
});

export const UPDATE_THEME_COMPONENT_DESCRIPTION =
  "Update one installed theme component to the theme's newer version, when the request needs something only that version has (a property, an option, a part, a variant or a slot: see newVersionAdds in read_component, inspect_element, the selection, or themeUpdates in the project summary). Every placement keeps its content and styles and gets the newer design; the update is in the turn's report and undone with the rest of it. Update only the components the request needs, never every one. It offers only the components this request may change everywhere they are placed. The result is the updated contract: then make the change the user asked for in your next step. When a component's update is held, this explains why: tell the user, and offer another way.";
export const UPDATE_THEME_COMPONENT_BRIEF =
  'Update one installed theme component to the newer theme version, when the request needs what it adds (newVersionAdds). Then make the change asked for. Update only what the request needs.';

/**
 * What a run may update, and change afterwards with the tools it has:
 * - site: anything (a whole-site run has the operations to change any placement);
 * - sections: a small whole-site run, whose page tool changes a page's top-level sections and nothing else;
 * - page: a page's run, every placement on that page (only its top-level sections for a small model's page tool);
 * - selection: every placement inside the selected element (for a small model's selection tools, which change the
 *   selected placement alone, only the selected component's own).
 * An update changes every placement, so each must be one the run may change (scope.ts checks the same).
 */
export type UpdateReach =
  | { kind: 'site' }
  | { kind: 'sections' }
  | { kind: 'page'; pageId: string; sectionsOnly: boolean }
  | { kind: 'selection'; owner: OwnerRef; nodeId: string; ownOnly: boolean };

function withinReach(state: ProjectState, id: string, reach: UpdateReach): boolean {
  if (reach.kind === 'site') return true;
  const placed = instancesOf(state, id);
  const section = (o: OwnerRef, nodeId: string) =>
    o.kind === 'page' && Object.hasOwn(state.pages, o.id) && state.pages[o.id].rootIds.includes(nodeId);
  // Placed nowhere yet: a whole-site run may update it before placing it.
  if (reach.kind === 'sections') return placed.every((p) => section(p.owner, p.node.id));
  if (reach.kind === 'page')
    return (
      placed.length > 0 &&
      placed.every((p) => p.owner.kind === 'page' && p.owner.id === reach.pageId && (!reach.sectionsOnly || section(p.owner, p.node.id)))
    );
  let inside: Set<string>;
  try {
    const tree = getTree(state, reach.owner);
    const selected = Object.hasOwn(tree.nodes, reach.nodeId) ? tree.nodes[reach.nodeId] : undefined;
    if (reach.ownOnly && (selected?.kind !== 'instance' || selected.definitionId !== id)) return false;
    inside = new Set(subtreeIds(tree, reach.nodeId));
  } catch {
    return false;
  }
  return (
    placed.length > 0 && placed.every((p) => p.owner.kind === reach.owner.kind && p.owner.id === reach.owner.id && inside.has(p.node.id))
  );
}

/**
 * Whether a selection is a whole element or placement, which may update a component: a part inside a placement (its
 * heading, one item, a component nested in it) reaches only what that part shows (see scope.ts).
 */
export function wholeSelection(
  state: ProjectState,
  sel: { owner: OwnerRef; nodeId: string; partId?: string; itemId?: string; nested?: boolean }
): boolean {
  if (sel.nested || sel.itemId !== undefined) return false;
  if (!sel.partId) return true;
  try {
    const n = getTree(state, sel.owner).nodes[sel.nodeId];
    const def = n?.kind === 'instance' && Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    const part = def && Object.hasOwn(def.parts, sel.partId) ? def.parts[sel.partId] : undefined;
    if (!def || !part) return false;
    // The part that is the design's root is the whole placement; a code component's parts are all its root.
    return def.tree ? def.tree.rootIds[0] === part.nodeId : true;
  } catch {
    return false;
  }
}

/**
 * Why a call names a component the run's update tool does not offer, or null: a model that ignored the schema's
 * choices (a local server without grammar support) is held to them all the same.
 */
export function outsideOffer(tool: ToolDefinition | undefined, rawArgs: string): string | null {
  const ids = (tool?.parameters as { properties?: { definitionId?: { enum?: unknown } } } | undefined)?.properties?.definitionId?.enum;
  if (!Array.isArray(ids)) return null;
  let id: unknown;
  try {
    id = (JSON.parse(rawArgs) as { definitionId?: unknown } | null)?.definitionId;
  } catch {
    return null;
  }
  if (typeof id !== 'string' || ids.includes(id)) return null;
  return `This request cannot update "${id}": it is placed where this request cannot change it, or its newer version could not be set with the tools this request has. Tell the user what the newer version adds, and that selecting the component, or allowing a wider change, lets you update it.`;
}

/** The tool, offered while the project has a theme update this run can take; its definitionId is one of those. */
export function updateThemeComponentTool(
  state: ProjectState,
  describe: { description: string; brief?: string },
  reach: UpdateReach
): ToolDefinition | null {
  const ids = themeUpdatesOf(state)
    .available.map((a) => a.id)
    .filter((id) => Object.hasOwn(state.components, id) && withinReach(state, id, reach));
  if (!ids.length) return null;
  return {
    name: 'update_theme_component',
    ...describe,
    parameters: {
      type: 'object',
      properties: { definitionId: { type: 'string', enum: ids, description: 'The installed theme component to update.' } },
      required: ['definitionId'],
      additionalProperties: false
    }
  };
}

/** Update one definition: the operation the Project health panel sends, for this one definition, granted to this call alone. */
export async function runUpdateThemeComponent(
  args: z.infer<typeof UPDATE_THEME_COMPONENT_ARGS>,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome> {
  const state = host.state();
  const def = Object.hasOwn(state.components, args.definitionId) ? state.components[args.definitionId] : undefined;
  // A theme component the project has not installed yet is placed at the theme's current version.
  if (!def) {
    const themed = listThemes()
      .flatMap((t) => t.components)
      .find((c) => c.id === args.definitionId);
    const message = themed
      ? `"${themed.name}" is not installed yet: placing it uses the theme's current version.`
      : `No component "${args.definitionId}".`;
    return toolError('INVALID_ARGUMENT', message);
  }
  const next = newerVersion(state, def);
  if (!next) {
    const later = themeUpdatesOf(state).kept.find((k) => k.id === def.id && k.newer);
    const why = def.owner === 'project' ? "it is the project's own component." : (later?.reason ?? 'it is already current.');
    return toolError('INVALID_ARGUMENT', `"${def.name}" has no newer theme version: ${why}`);
  }
  const reason = withRelease(state, def.id) ?? themeUpdatesOf(state).kept.find((k) => k.id === def.id)?.reason;
  const adds = themeUpdateChanges(def, next);
  if (reason !== undefined)
    return toolError('UPDATE_HELD', `"${def.name}" cannot be updated. ${heldNote(reason)}`, {
      details: { newVersionAdds: Object.keys(adds).length ? adds : null }
    });
  // The version described here, and no other a theme reloaded meanwhile ships: `added` is what this call takes.
  const ops: EditOperation[] = [
    { type: 'theme.refresh', definitionIds: [def.id], expected: { [def.id]: { from: definitionHash(def), to: definitionHash(next) } } }
  ];
  const res = await host.apply(ops, host.revision(), `Update ${def.name} to the theme's newer version`, callId, { themeRefresh: def.id });
  if (!res.ok) return applyFailure(res);
  const now = host.state().components[def.id] ?? next;
  return {
    ok: true,
    mutated: true,
    ops,
    results: res.results,
    content: {
      ok: true,
      revision: res.revision,
      updated: def.name,
      added: Object.keys(adds).length ? adds : null,
      component: componentDetail(now),
      note: 'Updated: every placement now uses this contract. Make the change the user asked for in your next step, with this revision.'
    }
  };
}

export const UPDATE_THEME_RELEASE_ARGS = z.object({
  version: z.string().describe('The newer release of the site’s theme to move the site onto, as the project summary names it.')
});

export const UPDATE_THEME_RELEASE_DESCRIPTION =
  "Move the whole site onto the newer release of its theme installed here (themeUpdates.release in the project summary), in one step the user can undo: the theme's base stylesheet, style defaults, fonts and motion defaults change to that release's, and every theme component that can safely take its version does, keeping each placement's content and settings. Components held back stay as they are. The site's own styles stay its own. Only when the user asks to update the site's theme, or a request needs what the release brings and they agree to the whole site's look changing. The result says what changed and what stayed: tell the user.";
export const UPDATE_THEME_RELEASE_BRIEF =
  'Move the whole site onto the newer release of its theme (themeUpdates.release), its styles and components together. Only when the user asks for it.';

/** The tool, offered to a whole-site run while a newer release of the site's theme can be taken (#5353). */
export function updateThemeReleaseTool(state: ProjectState, describe: { description: string; brief?: string }): ToolDefinition | null {
  const r = themeUpdatesOf(state).release;
  if (!r || r.blocked.length) return null;
  return {
    name: 'update_theme_release',
    ...describe,
    parameters: {
      type: 'object',
      properties: { version: { type: 'string', enum: [r.version], description: `The newer release of ${r.name} installed here.` } },
      required: ['version'],
      additionalProperties: false
    }
  };
}

/**
 * Move the site onto the newer release of its theme: the operation Project health sends (#5353), for the release and the
 * component updates the project offers now, so the run takes exactly what it was described.
 */
export async function runUpdateThemeRelease(
  args: z.infer<typeof UPDATE_THEME_RELEASE_ARGS>,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome> {
  const r = themeUpdatesOf(host.state()).release;
  if (!r) return toolError('INVALID_ARGUMENT', 'The site already uses the newest release of its theme installed here.');
  if (args.version !== r.version)
    return toolError('INVALID_ARGUMENT', `${r.name} ${r.version} is the newer release installed here, not ${args.version}.`);
  if (r.blocked.length)
    return toolError(
      'UPDATE_HELD',
      `The site can't move to ${r.name} ${r.version} yet: ${r.blocked.join(' ')} Tell the user what to change first.`
    );
  const ops: EditOperation[] = [
    {
      type: 'theme.refresh',
      release: { from: { version: r.from, digest: r.fromDigest }, to: { version: r.version, digest: r.digest } },
      expected: Object.fromEntries(r.available.map((u) => [u.id, { from: u.from, to: u.to }]))
    }
  ];
  const res = await host.apply(ops, host.revision(), `Update the site to ${r.name} ${r.version}`, callId);
  if (!res.ok) return applyFailure(res);
  return {
    ok: true,
    mutated: true,
    ops,
    results: res.results,
    content: {
      ok: true,
      revision: res.revision,
      release: `${r.name} ${r.version}`,
      was: r.from,
      updated: r.available.map((u) => u.name),
      ...(r.kept.length ? { held: r.kept.map((k) => ({ name: k.name, reason: clip(k.reason) })) } : {}),
      note: `The site now uses ${r.name} ${r.version}: its theme styles and fonts are that release's. Tell the user what changed, and that one undo takes it back.`
    }
  };
}
