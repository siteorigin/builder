/**
 * The style preset operations (#5388): a preset's create, change, rename and removal, and an element's ordered links to
 * presets (shared/element-presets.ts). A preset's values pass the same checks node.setStyle gives an element's, so a
 * preset never holds what an element could not.
 */
import type { Op } from '@shared/ops';
import type { ProjectState, StylePreset, StyleValue } from '@shared/types';
import {
  isStylePresetId,
  linkedIds,
  MAX_LINKED_PRESETS,
  MAX_STYLE_PRESETS,
  presetById,
  forEachPresetLink,
  presetLinkError,
  presetStyleError,
  presetValueError,
  presetUses,
  sitePresets,
  STYLE_PRESET_NAME_MAX,
  type PresetUse
} from '@shared/element-presets';
import { ownerLabel } from '@shared/owner-label';
import { newId } from '@shared/ids';
import { EngineError, fail, getNode } from './tree';
import { editableTree } from './apply-helpers';
import { checkedStyleValue } from './apply-nodes';
import type { OpResult } from './apply-types';

/** The site's presets, made when the first one is. */
function presetsOf(state: ProjectState): Record<string, StylePreset> {
  const all = sitePresets(state.tokens);
  if (all !== state.tokens.stylePresets) state.tokens.stylePresets = all;
  return state.tokens.stylePresets!;
}

function presetAt(state: ProjectState, presetId: string): StylePreset {
  return presetById(state.tokens, presetId) ?? fail(`The site has no style preset "${presetId}".`);
}

/** A name as it is kept: trimmed, and not another preset's (whatever its case). */
function presetName(state: ProjectState, name: string, self?: string): string {
  const trimmed = name.trim();
  if (!trimmed) fail('Give the style preset a name.');
  if (trimmed.length > STYLE_PRESET_NAME_MAX) fail(`A style preset's name is at most ${STYLE_PRESET_NAME_MAX} characters.`);
  const folded = trimmed.toLocaleLowerCase();
  for (const [id, p] of Object.entries(sitePresets(state.tokens)))
    if (id !== self && typeof p?.name === 'string' && p.name.trim().toLocaleLowerCase() === folded)
      fail(`The site already has a style preset called "${p.name}". Choose another name.`);
  return trimmed;
}

/** A value a preset may hold for `property`, as it is stored. */
function presetValue(state: ProjectState, property: string, value: StyleValue): StyleValue {
  const err = presetStyleError(property) ?? presetValueError(value);
  if (err) fail(err);
  return checkedStyleValue(state, property, value);
}

export function stylePresetCreate(state: ProjectState, op: Op<'stylePreset.create'>): OpResult {
  const all = sitePresets(state.tokens);
  if (Object.keys(all).length >= MAX_STYLE_PRESETS) fail(`A site keeps at most ${MAX_STYLE_PRESETS} style presets. Remove one first.`);
  const name = presetName(state, op.name);
  let id = op.presetId;
  if (id !== undefined) {
    if (!isStylePresetId(id)) fail(`"${id}" is not a style preset ID: use sp_ and 8 lowercase letters or digits, or leave it out.`);
    if (Object.hasOwn(all, id)) fail(`The site already has a style preset "${id}".`);
  } else
    do id = newId('sp');
    while (Object.hasOwn(all, id));
  const styles: Record<string, StyleValue> = {};
  for (const [property, value] of Object.entries(op.styles ?? {})) styles[property] = presetValue(state, property, value);
  presetsOf(state)[id] = { name, styles };
  return { presetId: id };
}

export function stylePresetSetStyle(state: ProjectState, op: Op<'stylePreset.setStyle'>): OpResult {
  const preset = presetAt(state, op.presetId);
  // Clearing one is always allowed, so a hand-edited preset can be cleaned up.
  if (op.value === null) delete preset.styles[op.property];
  else preset.styles[op.property] = presetValue(state, op.property, op.value);
  return {};
}

export function stylePresetRename(state: ProjectState, op: Op<'stylePreset.rename'>): OpResult {
  const preset = presetAt(state, op.presetId);
  preset.name = presetName(state, op.name, op.presetId);
  return {};
}

/** Where a preset is used, in words: "Home (2), Header". */
export function presetUsePlaces(state: ProjectState, uses: readonly PresetUse[]): string {
  const counts = new Map<string, number>();
  for (const u of uses) {
    const label = ownerLabel(state, u.owner);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const places = [...counts].map(([label, n]) => (n > 1 ? `${label} (${n})` : label));
  return places.length > 4 ? `${places.slice(0, 4).join(', ')} and ${places.length - 4} more` : places.join(', ');
}

export function stylePresetRemove(state: ProjectState, op: Op<'stylePreset.remove'>): OpResult {
  const preset = presetAt(state, op.presetId);
  const uses = presetUses(state).get(op.presetId) ?? [];
  if (uses.length && !op.detach)
    throw new EngineError(
      'VALIDATION_FAILED',
      `"${preset.name}" is linked to ${uses.length} element${uses.length === 1 ? '' : 's'} (${presetUsePlaces(state, uses)}). Unlink it from them first, or remove it with "detach" to unlink it everywhere.`,
      { references: uses.length }
    );
  forEachPresetLink(state, (_, node) => {
    const rest = linkedIds(node).filter((id) => id !== op.presetId);
    if (rest.length) node.stylePresets = rest;
    else delete node.stylePresets;
  });
  delete state.tokens.stylePresets![op.presetId];
  if (!Object.keys(state.tokens.stylePresets!).length) delete state.tokens.stylePresets;
  return { detached: uses.length };
}

export function nodeSetStylePresets(state: ProjectState, op: Op<'node.setStylePresets'>): OpResult {
  const tree = editableTree(state, op.owner);
  const node = getNode(tree, op.nodeId);
  // Unlinking every preset is always allowed, so a hand-edited document can be cleaned up.
  if (!op.presetIds.length) {
    delete node.stylePresets;
    return {};
  }
  const err = presetLinkError(op.owner.kind, node);
  if (err) fail(err);
  if (op.presetIds.length > MAX_LINKED_PRESETS) fail(`An element links to at most ${MAX_LINKED_PRESETS} style presets.`);
  if (new Set(op.presetIds).size !== op.presetIds.length) fail('Each style preset is linked once: list it in one place.');
  for (const id of op.presetIds) presetAt(state, id);
  node.stylePresets = [...op.presetIds];
  return {};
}
