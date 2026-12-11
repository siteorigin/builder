/**
 * Style presets (#5388): named sets of resting styles kept with the site's styles (TokensDoc.stylePresets) and linked,
 * in order, to elements of pages, the shared header and footer, and collections' layouts (NodeBase.stylePresets). The
 * stylesheet writes each linked preset's rules under the element's own class, weakest first, and the element's own rules
 * after them: a later preset wins over an earlier one, the element's own styles win over every preset, and clearing one
 * of them shows the preset's value again. A change to a preset restyles every element linked to it. The exported site
 * keeps plain CSS: no class, name or ID of a preset reaches it.
 *
 * A preset holds only what paints, spaces and sets type on the element itself, for all sizes at rest. Layout, size,
 * position, visibility, motion, pictures and custom CSS stay on the element, where the generator, the checks and the
 * editor decide things from them (a layout's markup, what is hidden, what moves), so nothing else has to read through a
 * preset.
 */
import { RESPONSIVE_SCOPES, responsiveScopesAt } from './responsive-scopes';
import { isVariableStyleKey } from './part-variables';
import type {
  GraphNode,
  NodeTree,
  OwnerKind,
  OwnerRef,
  ResponsiveScope,
  ResponsiveStyles,
  StylePreset,
  StyleProps,
  TokensDoc
} from './types';
import { STYLE_COVERS, STYLE_PROP_MAP } from './styles';

/** A preset's ID: `sp_` and lowercase letters and digits, as `newId('sp')` makes one. */
const PRESET_ID = /^sp_[a-z0-9]{8,32}$/;
export const isStylePresetId = (v: unknown): v is string => typeof v === 'string' && PRESET_ID.test(v);
/** The longest name a preset is given. */
export const STYLE_PRESET_NAME_MAX = 60;
/** The most presets a site keeps. */
export const MAX_STYLE_PRESETS = 200;
/** The most presets one element links to. */
export const MAX_LINKED_PRESETS = 8;

const PRESET_GROUPS: ReadonlySet<string> = new Set(['spacing', 'typography', 'appearance']);
/**
 * In those groups, but read by more than the element's own rule: a truncation changes a link's markup, pictures need
 * their media, and a link's underline reveal paints its background image, which a theme's button background would lose to.
 */
const KEPT_ON_ELEMENT: ReadonlySet<string> = new Set(['truncate', 'backgroundImage', 'backgroundClip', 'underlineReveal']);

/** Whether a preset may hold `prop`: its spacing, type and appearance, at rest. */
export const isPresetStyleProp = (prop: string): boolean =>
  Object.hasOwn(STYLE_PROP_MAP, prop) && PRESET_GROUPS.has(STYLE_PROP_MAP[prop].group) && !KEPT_ON_ELEMENT.has(prop);

/** The style properties a preset may hold, in the Inspector's order. */
export const PRESET_STYLE_PROPS: readonly string[] = Object.keys(STYLE_PROP_MAP).filter(isPresetStyleProp);

/** Why a preset can't hold `prop`, or null when it can. */
export function presetStyleError(prop: string): string | null {
  if (isPresetStyleProp(prop)) return null;
  // A code component's part variable (shared/part-variables.ts) means something only on that component's part, which a
  // preset is never linked to.
  if (isVariableStyleKey(prop))
    return `${prop} is a layout variable a code component's part declares, set on that placement's part: a style preset holds spacing, type and appearance only.`;
  if (!Object.hasOwn(STYLE_PROP_MAP, prop)) return `Unknown style property "${prop}".`;
  return `${STYLE_PROP_MAP[prop].label} stays on the element: a style preset holds spacing, type and appearance only (colors, borders, corners, shadows).`;
}

const PRIORITY = /!\s*important/i;

/**
 * Why a preset can't hold `value`, or null: a priority (`!important`) in it would beat the element's own styles, which
 * always win over its presets.
 */
export function presetValueError(value: unknown): string | null {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  return PRIORITY.test(text) ? "A style preset's value can't be !important: an element's own styles always win over its presets." : null;
}

/** The trees whose elements may link presets: those the site's stylesheet styles one by one. */
export const PRESET_OWNERS: ReadonlySet<OwnerKind> = new Set<OwnerKind>(['page', 'shell', 'template', 'archive']);
const PRESET_NODE_KINDS: ReadonlySet<GraphNode['kind']> = new Set<GraphNode['kind']>([
  'element',
  'text',
  'image',
  'link',
  'icon',
  'divider'
]);

/** Why `node`, in a tree of `owner`'s kind, can't link presets, or null when it can. */
export function presetLinkError(owner: OwnerKind, node: Pick<GraphNode, 'kind'>): string | null {
  if (!PRESET_OWNERS.has(owner))
    return "Style presets link to elements of pages, the shared header and footer, and collections' layouts, not a component's design.";
  if (!PRESET_NODE_KINDS.has(node.kind))
    return node.kind === 'instance'
      ? 'A component placement takes no style presets: link them to an element of a page instead.'
      : 'A list or a slot renders no element of its own, so it takes no style presets: link them to the element around it or inside it.';
  return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The site's presets as stored, own keys only; a hand-edited record that is not one is none (validation reports it). */
export function sitePresets(tokens: Pick<TokensDoc, 'stylePresets'> | undefined): Record<string, StylePreset> {
  const all = tokens?.stylePresets;
  return isRecord(all) ? (all as Record<string, StylePreset>) : {};
}

/** The preset with this ID, when the site has a well-formed one. */
export function presetById(tokens: Pick<TokensDoc, 'stylePresets'> | undefined, id: string): StylePreset | undefined {
  const all = sitePresets(tokens);
  const p = Object.hasOwn(all, id) ? all[id] : undefined;
  return isRecord(p) && typeof p.name === 'string' && isRecord(p.styles) ? p : undefined;
}

/** The IDs a node links to, as stored: none for a field a hand-edited document left as something else. */
export function linkedIds(node: { stylePresets?: unknown }): string[] {
  return Array.isArray(node.stylePresets) ? node.stylePresets.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * The presets a node links to that the site has, weakest first, each once. A link to a preset the site no longer has
 * links nothing (validation reports it).
 */
export function linkedPresets(
  tokens: Pick<TokensDoc, 'stylePresets'> | undefined,
  node: { stylePresets?: unknown }
): Array<{ id: string; preset: StylePreset }> {
  const out: Array<{ id: string; preset: StylePreset }> = [];
  const seen = new Set<string>();
  for (const id of linkedIds(node)) {
    if (seen.has(id)) continue;
    seen.add(id);
    const preset = presetById(tokens, id);
    if (preset) out.push({ id, preset });
  }
  return out;
}

/** A preset's rules as the stylesheet writes them: only what a preset may hold. */
export function presetRules(preset: StylePreset): StyleProps {
  return Object.fromEntries(Object.entries(preset.styles).filter(([k, v]) => isPresetStyleProp(k) && !presetValueError(v)));
}

/**
 * What an element's linked presets give it at rest, size by size, as its style controls show it beneath its own values
 * (#5388): a later preset over an earlier one, and a side or corner left out where a covering style written after it
 * (a later preset's, or the element's own for all sizes or that size: a padding pair, Border, Corner radius, a text
 * style, truncation) beats it, as the stylesheet cascades them. Within one rule a covering style is written before what
 * it covers.
 * Undefined when it links none the site has.
 */
export function presetsShown(
  tokens: Pick<TokensDoc, 'stylePresets'> | undefined,
  node: { stylePresets?: unknown; styles?: ResponsiveStyles }
): ResponsiveStyles | undefined {
  const linked = linkedPresets(tokens, node);
  if (!linked.length) return undefined;
  const drop = (into: StyleProps, rules: StyleProps | undefined) => {
    for (const k of Object.keys(rules ?? {})) for (const part of STYLE_COVERS[k] ?? []) delete into[part];
  };
  const merged: StyleProps = {};
  for (const { preset } of linked) {
    const rules = presetRules(preset);
    // One preset writes its covering styles before its sides and corners, which win over them there.
    drop(merged, rules);
    Object.assign(merged, rules);
  }
  const own = node.styles ?? {};
  const at = (scopes: ResponsiveScope[]) => {
    const out = { ...merged };
    for (const scope of scopes) drop(out, own[scope]);
    return out;
  };
  return Object.fromEntries(
    RESPONSIVE_SCOPES.map((scope) => [scope, at(scope === 'base' ? ['base'] : responsiveScopesAt(scope))])
  ) as ResponsiveStyles;
}

/** One element linked to a preset. */
export interface PresetUse {
  owner: OwnerRef;
  nodeId: string;
}

/** The trees presets can be linked in, as stored. */
type PresetTrees = {
  pages: Record<string, NodeTree>;
  site: { shell: { header: NodeTree; footer: NodeTree } };
  collections?: Record<string, { settings?: { template?: NodeTree; archiveTemplate?: NodeTree } }>;
  components: Record<string, { tree?: NodeTree }>;
};

/**
 * Visit every node that links presets, wherever it is stored: every page (one left out of the pages' order too), the
 * shared header and footer, collections' layouts, and components' designs (where validation reports a link).
 */
export function forEachPresetLink(state: PresetTrees, fn: (owner: OwnerRef, node: GraphNode) => void): void {
  const walk = (kind: OwnerKind, id: string, tree: NodeTree | undefined) => {
    if (!tree || !isRecord(tree.nodes)) return;
    for (const nodeId of Object.keys(tree.nodes)) {
      const n = tree.nodes[nodeId];
      if (isRecord(n) && n.stylePresets !== undefined) fn({ kind, id }, n);
    }
  };
  walk('shell', 'header', state.site.shell.header);
  walk('shell', 'footer', state.site.shell.footer);
  for (const id of Object.keys(state.pages ?? {})) walk('page', id, state.pages[id]);
  for (const id of Object.keys(state.collections ?? {})) {
    walk('template', id, state.collections![id]?.settings?.template);
    walk('archive', id, state.collections![id]?.settings?.archiveTemplate);
  }
  for (const id of Object.keys(state.components ?? {})) walk('component', id, state.components[id]?.tree);
}

/** Every element linked to each preset, by preset ID (see forEachPresetLink). */
export function presetUses(state: PresetTrees): Map<string, PresetUse[]> {
  const out = new Map<string, PresetUse[]>();
  forEachPresetLink(state, (owner, node) => {
    for (const presetId of new Set(linkedIds(node))) {
      const list = out.get(presetId) ?? [];
      list.push({ owner, nodeId: node.id });
      out.set(presetId, list);
    }
  });
  return out;
}

/**
 * What is wrong with a node's links to presets as stored, each said of "it": a field that is not a list of IDs, links
 * where none may be, more than an element takes, a preset linked twice, or one the site does not have. A link that
 * links nothing writes nothing.
 */
export function presetLinkProblems(
  tokens: Pick<TokensDoc, 'stylePresets'> | undefined,
  owner: OwnerKind,
  node: Pick<GraphNode, 'kind'> & { stylePresets?: unknown }
): Array<{ severity: 'error' | 'warning'; message: string }> {
  const raw = node.stylePresets;
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string'))
    return [{ severity: 'error', message: 'its style presets are not a list of preset IDs, so it is linked to none.' }];
  if (!raw.length) return [];
  const where = presetLinkError(owner, node);
  if (where) return [{ severity: 'error', message: `it links style presets, which do nothing there. ${where}` }];
  const out: Array<{ severity: 'error' | 'warning'; message: string }> = [];
  if (raw.length > MAX_LINKED_PRESETS)
    out.push({ severity: 'warning', message: `it links ${raw.length} style presets; an element takes at most ${MAX_LINKED_PRESETS}.` });
  const seen = new Set<string>();
  for (const id of raw as string[]) {
    if (seen.has(id)) {
      out.push({
        severity: 'warning',
        message: `it links the style preset "${presetById(tokens, id)?.name ?? id}" twice; only its first place counts.`
      });
      continue;
    }
    seen.add(id);
    if (!presetById(tokens, id))
      out.push({
        severity: 'error',
        message: `it links the style preset "${id}", which the site doesn't have, so that link does nothing.`
      });
  }
  return out;
}

/** What is wrong with one preset's record as stored, apart from its values (checked as any element's styles). */
export function presetRecordProblems(id: string, preset: unknown, others: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  if (!isStylePresetId(id)) out.push(`"${id}" is not a style preset ID (sp_ and lowercase letters or digits).`);
  if (!isRecord(preset)) return [...out, `The style preset "${id}" is not a preset, so nothing linked to it is styled by it.`];
  const name = typeof preset.name === 'string' ? preset.name.trim() : '';
  if (!name || name.length > STYLE_PRESET_NAME_MAX)
    out.push(`The style preset "${id}" needs a name of 1 to ${STYLE_PRESET_NAME_MAX} characters.`);
  else if (others.get(name.toLocaleLowerCase()) !== id) out.push(`Two style presets are called "${name}". Rename one.`);
  if (!isRecord(preset.styles)) out.push(`The style preset "${name || id}" holds no styles, so nothing linked to it is styled by it.`);
  else
    for (const [prop, value] of Object.entries(preset.styles)) {
      const err = presetStyleError(prop) ?? presetValueError(value);
      if (err) out.push(`The style preset "${name || id}": ${err} Nothing is written for it.`);
    }
  return out;
}

/**
 * Why content (the nodes `ids` of `tree`) can't land in a tree of `owner`'s kind, or null when it can: a component's
 * design takes no style presets, so content linking one is refused there, naming the preset, rather than landing with
 * links that do nothing.
 */
export function presetLinksRefused(
  tokens: Pick<TokensDoc, 'stylePresets'> | undefined,
  owner: OwnerKind,
  tree: NodeTree,
  ids: Iterable<string>
): string | null {
  if (PRESET_OWNERS.has(owner)) return null;
  for (const id of ids) {
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    const first = n ? linkedIds(n)[0] : undefined;
    if (first === undefined) continue;
    const name = presetById(tokens, first)?.name ?? first;
    return `Part of this content links the style preset "${name}", and a component's design takes no style presets. Unlink its style presets first.`;
  }
  return null;
}

/** Drop the links of the nodes `ids` of `tree` to presets the site no longer has: copied content whose preset was removed since. */
export function dropMissingPresetLinks(tokens: Pick<TokensDoc, 'stylePresets'> | undefined, tree: NodeTree, ids: Iterable<string>): void {
  for (const id of ids) {
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (!n || n.stylePresets === undefined) continue;
    const kept = linkedIds(n).filter((presetId) => !!presetById(tokens, presetId));
    if (kept.length) n.stylePresets = kept;
    else delete n.stylePresets;
  }
}
