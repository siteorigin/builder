import { designLayers } from '@shared/variants';
import type {
  StyleScope,
  StyleState,
  StyleValue,
  ComponentDefinition,
  ResponsiveStyles,
  ProjectState,
  OwnerRef,
  ImageValue,
  InstanceNode,
  ElementRef,
  GraphNode,
  NodeTree
} from '@shared/types';
import { isBinding, styleScopeKey } from '@shared/types';
import { cascadeStyles } from '@shared/styles';
import { paintsGradient } from '@shared/gradient';
import { codePartImage } from '@generator/checks';
import type { EditOperation } from '@shared/ops';
import { enclosingRepeatProp, getTree } from '@engine/tree';
import { hoverPresetTarget } from '@engine/hover-presets';
import type { HoverPresetsAt } from '../HoverPresets';
import { placementRole } from '@engine/insert-role';
import { getState, saveInLane, useStore } from '../../store';
import { endPointedPick, endStep, pointPick, savePick, showStep, type StylePick } from '../../lib/style-preview';
import { onEditorEscape } from '../../components/Tooltip';
import { scopeForWidth } from '@shared/styles';
import type { FocusImage } from '../FocusEditor';
import { treeFor, shownOrDefault, assetUrl } from '@shared/model';
import { enclosingGroup, withoutGroupStates } from '@shared/interaction-groups';
import { columnSizesOps } from '@shared/container-layout';

/**
 * A style edit's history key: changes to one property in a row merge into one Undo step. A focal point and a gradient
 * are the exceptions: each drag, typed value or Center is its own step, so Undo goes back one drag at a time. A
 * gradient's editor saves once as a stop, angle or centre is let go (#4520), on a background or an image's overlay.
 * So is a save that asks for its own step (`ownStep`): a field or a slider dragged and let go (#5204).
 */
export const styleKey = (property: string, key: string, value?: StyleValue | null, opts?: StyleSaveOptions) =>
  opts?.ownStep || property === 'objectPosition' || paintsGradient(property, value) ? undefined : key;

/**
 * The edits an element's own style change brings with it, planned on the project as it is now: column sizes for all
 * sizes on a split whose columns span its tracks clear those spans, so the columns sit side by side one to a track
 * (#6505). Saved in the same batch, they are one change and one Undo, sent with the revision they were planned on so
 * an edit landing first (a column moved away) refuses them rather than clearing a span somewhere else.
 */
export function styleChangesWith(
  owner: OwnerRef,
  nodeId: string,
  scope: StyleScope,
  property: string,
  value: StyleValue | null,
  inState?: StyleState
): { ops: EditOperation[]; revision?: number } {
  const snap = getState().snapshot;
  if (!snap?.state || inState || scope !== 'base' || property !== 'gridTemplate') return { ops: [] };
  const ops = columnSizesOps(snap.state, owner, nodeId, value);
  return ops.length ? { ops, revision: snap.revision } : { ops };
}

/** A style change's size or container width, and its interactive state (hover, focus, pressed) when it is for one. */
export const styleAt = (scope: StyleScope, inState?: StyleState) => (inState ? { scope, state: inState } : { scope });

/** How a style control's save is kept in History: `ownStep`, a step of its own, never joined to the change before it. */
export interface StyleSaveOptions {
  ownStep?: boolean;
}
/** A style control's save, as StyleControls calls it. */
export type StyleSave = (
  property: string,
  value: StyleValue | null,
  expectedRevision?: number,
  inState?: StyleState,
  opts?: StyleSaveOptions
) => unknown;
/** The styles a control sets: an element's own (no part), or a placement's part ('root' for the placement itself). */
export interface StyleTarget {
  owner: OwnerRef;
  nodeId: string;
  partId?: string;
}
/** One control of one set of styles: a later pick there takes the place of the one it shows. */
const pickId = (t: StyleTarget, property: string) => JSON.stringify([t.owner.kind, t.owner.id, t.nodeId, t.partId ?? '', property]);
/** A pick as lib/style-preview judges it, against the project now and the size the canvas shows; null without a project. */
function pickAt(t: StyleTarget, scope: StyleScope, property: string, value: StyleValue | null, inState?: StyleState): StylePick | null {
  const s = getState();
  const state = s.snapshot?.state;
  if (!state) return null;
  // Never shown while the AI is changing the project, nor over a state the canvas is made to show: only saved.
  const quiet = !!(s.snapshot?.aiBusy || s.styleState);
  return {
    state,
    owner: t.owner,
    nodeId: t.nodeId,
    partId: t.partId,
    scope,
    inState,
    property,
    value,
    size: scopeForWidth(s.viewport),
    quiet
  };
}
/**
 * A style control's save that sends the saves of one style at one size one at a time, the newest waiting while one is
 * on its way (saveInLane), so arrows held on a field or a handle never queue a save per step (#4596). `lane` names the
 * styles it sets (an element, a part, a design's look). One made on a given revision (a drag, a focal point) is sent at
 * once: held, it would find the project moved on.
 */
export const savedInLane =
  (lane: string, scope: StyleScope, save: StyleSave): StyleSave =>
  (property, value, expectedRevision, inState, opts) =>
    // A focal point or a gradient is saved once per gesture, each its own Undo step (styleKey): never one in place of another.
    expectedRevision === undefined && styleKey(property, lane, value) !== undefined
      ? saveInLane(
          `style:${lane}:${JSON.stringify([property, styleScopeKey(scope, inState)])}`,
          () => save(property, value, undefined, inState, opts),
          // A drag let go is its own Undo step: never let go for a save after it, only sent ahead of it.
          !!opts?.ownStep
        )
      : save(property, value, expectedRevision, inState, opts);

/**
 * A style control's save that shows the style on the canvas the moment it is chosen, when it can be, before the save
 * has been generated and published (lib/style-preview), and goes in its lane (savedInLane).
 */
export const savedWithPreview = (t: StyleTarget, scope: StyleScope, save: StyleSave): StyleSave => {
  const laned = savedInLane(JSON.stringify([t.owner.kind, t.owner.id, t.nodeId, t.partId ?? '']), scope, save);
  return (property, value, expectedRevision, inState, opts) =>
    savePick(
      pickId(t, property),
      () => pickAt(t, scope, property, value, inState),
      () => laned(property, value, expectedRevision, inState, opts)
    );
};
/**
 * A colour dragged in its picker shows each step at once; the step saved last is the one handed to its save. Null takes
 * the control's step off the canvas, so the page shows what is saved (an axis let go where it began, #4527), but leaves
 * one already sent with its save: a control may save its last step and then end its drag, with no flicker between.
 */
export const previewStyle = (t: StyleTarget, scope: StyleScope) => (property: string, value: StyleValue | null) =>
  value === null ? endStep(pickId(t, property)) : showStep(pickId(t, property), pickAt(t, scope, property, value));

/**
 * An option pointed at in a style control's list (a preset, a site style), shown on the canvas before it is chosen;
 * null takes it off (lib/style-preview, #4594). Only the resting style: a state's options show when chosen.
 */
export const pointStyle = (t: StyleTarget, scope: StyleScope) => (property: string, value: StyleValue | null) =>
  value === null ? endPointedPick() : pointPick(pickId(t, property), pickAt(t, scope, property, value));
// Escape puts the page back, a tooltip open over the list or not. The open list's own Escape closes it, so the key goes on.
onEditorEscape(() => (endPointedPick(), false));

/**
 * A design's rules on one of its nodes as its stylesheet writes them: without the group states no group of the design
 * around that node shows (see interaction-groups), so a dormant one never reads as what a placement starts from.
 */
export const shownDesign = (def: ComponentDefinition, nodeId: string, styles: ResponsiveStyles | undefined) =>
  enclosingGroup(def.tree, nodeId) !== null ? styles : withoutGroupStates(styles);

export const shownLayers = <L extends { styles?: ResponsiveStyles }>(def: ComponentDefinition, nodeId: string, layers: L[]): L[] =>
  enclosingGroup(def.tree, nodeId) !== null ? layers : layers.map((l) => ({ ...l, styles: withoutGroupStates(l.styles) }));

/** Whether an interaction group encloses a node of a document, so the node's group states can show. */
export const inGroupAt = (state: ProjectState, owner: OwnerRef, nodeId: string) => enclosingGroup(treeFor(state, owner), nodeId) !== null;

/**
 * The resets a Style section asks for, as one step: every change at a size (or at every size), or only the changes
 * of some interactive states there.
 */
export function styleResets(
  op: Omit<Extract<EditOperation, { type: 'node.resetStyles' }>, 'scope' | 'state'>,
  scope?: StyleScope,
  states?: StyleState[]
): EditOperation[] {
  return states?.length ? states.map((st) => ({ ...op, scope, state: st })) : [{ ...op, scope }];
}

/** A reset's name: `words`, or with only some states reset, which ones ("Reset hover and focus styles"). */
const RESET_STATE_WORDS: Record<StyleState, string> = {
  groupHover: 'group hover',
  groupFocus: 'group focus',
  hover: 'hover',
  selected: 'selected',
  focus: 'focus',
  active: 'active'
};

export const resetWords = (words: string, states?: StyleState[]) => {
  const names = (states ?? []).map((st) => RESET_STATE_WORDS[st]);
  return names.length
    ? `Reset ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]} styles`
    : words;
};

/** Where the preview serves pictures from, once it is running. */
export const useDevUrl = () => useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));

/** An image as the page shows it, a repeated item's field default included (`shownOrDefault`). */
export const shownImage = shownOrDefault;

/**
 * The picture an image shows, for choosing its focal point, with the style rules under its own. `value` is the
 * image as the page shows it (`shownValue`), undefined when that can't be told; `unknown` then says why.
 */
export function focusImage(
  state: ProjectState,
  devUrl: string | null,
  value: unknown,
  below: FocusImage['below'],
  unknown: string,
  own?: ResponsiveStyles
): FocusImage {
  if (value === undefined || isBinding(value)) return { src: null, below, own, missing: unknown };
  const assetId = (value as ImageValue | null)?.assetId;
  const asset = assetId && Object.hasOwn(state.assets.assets, assetId) ? state.assets.assets[assetId] : undefined;
  if (!asset) return { src: null, below, own, missing: 'No picture is chosen yet.' };
  return { src: assetUrl(devUrl, asset.file), width: asset.width, height: asset.height, below, own };
}

/**
 * The picture a code placement's part shows, for choosing its focus on it (#2225), where `ref` is the part as the page
 * shows it (one item's, for a part repeated in a list): the part's own Style and its placement's Part menu (#4219)
 * show the same. The code's own rules are no style record, so nothing lies under `below`; the release's code always
 * crops its pictures to a shape of its own, which the canvas measures (see FocusImage.codeBox). Only a release's code
 * (or a Make unique copy of it, which keeps its pack) is known to crop its pictures that way: undefined for any other.
 */
export function codePartPicture(
  state: ProjectState,
  devUrl: string | null,
  def: ComponentDefinition,
  ref: ElementRef & { partId: string },
  below: FocusImage['below'],
  unknown: string
): FocusImage | undefined {
  const picture = def.owner === 'theme' || def.provenance?.pack ? codePartImage(def, ref.partId) : null;
  return picture ? { ...focusImage(state, devUrl, shownImage(state, ref, picture), below, unknown), codeBox: true } : undefined;
}

/**
 * What a single item shows under its own styles: the part's design, then the placement's shared changes, which win
 * over the design at every size (a shared all-sizes value beats the design's phone value). Cascaded the way the
 * stylesheet writes them, so each size carries the whole cascade.
 */
export function sharedPartStyles(def: ComponentDefinition, nodeId: string, inst: InstanceNode, partId: string): ResponsiveStyles {
  const design = designLayers(def, nodeId, inst.variants);
  // The shared rule shows again what the node's own styles or its selected options hide, as the stylesheet writes it.
  return cascadeStyles([
    ...design,
    { styles: inst.overrides?.[partId], strength: 3, wideColumns: true, unhides: design.map((l) => l.styles) }
  ]);
}

/** The selection one level up: the component a part belongs to (what Escape selects). */
export function parentOf(sel: ElementRef): ElementRef {
  return { owner: sel.owner, instancePath: sel.instancePath.slice(0, -1), nodeId: sel.instancePath[sel.instancePath.length - 1] };
}

/** Number of style values set across sizes. */
export function countStyles(styles: ResponsiveStyles | undefined): number {
  return Object.values(styles ?? {}).reduce((n, sc) => n + Object.keys(sc ?? {}).length, 0);
}

export const changes = (n: number) => `${n} change${n === 1 ? '' : 's'}`;

/** The nearest repeat enclosing a node in a definition tree, if any. */
export const enclosingRepeat = enclosingRepeatProp;

/** The code component a placement renders: its own, or the one at the root of the designs it places. */
export function renderedCode(state: ProjectState, node: GraphNode): ComponentDefinition | undefined {
  for (let n: GraphNode | undefined = node, seen = new Set<string>(); n?.kind === 'instance' && !seen.has(n.definitionId);) {
    seen.add(n.definitionId);
    const def: ComponentDefinition | undefined = state.components[n.definitionId];
    if (def?.kind === 'code') return def;
    n = def?.tree?.nodes[def.tree.rootIds[0]];
  }
  return undefined;
}

/**
 * A part of a placed component. `everywhere` is the component being edited everywhere when the part belongs to a
 * component placed in its design: changes then go to that design, for every placement of it.
 */
/**
 * What the placement a selection belongs to is called (#661): a component when it sits inside another component, a
 * layout or a slot, or is made to go inside layouts; otherwise one of the page's sections.
 */
export function placementNoun(state: ProjectState, sel: ElementRef): 'section' | 'component' {
  return sel.instancePath.length > 1 || placementRole(state, sel.owner, sel.instancePath[0] ?? sel.nodeId) === 'element'
    ? 'component'
    : 'section';
}

/** Where the Inspector's hover presets go for `node` (or its part, or one item of it), or nowhere when its tree is gone. */
export function presetsAt(
  state: ProjectState,
  owner: OwnerRef,
  node: GraphNode,
  styles: ResponsiveStyles | undefined,
  partId?: string,
  itemId?: string,
  subject?: string
): HoverPresetsAt | undefined {
  let tree: NodeTree;
  try {
    tree = getTree(state, owner);
  } catch {
    return undefined;
  }
  return {
    owner,
    nodeId: node.id,
    ...(partId !== undefined ? { partId } : {}),
    ...(itemId !== undefined ? { itemId } : {}),
    target: hoverPresetTarget(state.components, tree, node, partId),
    styles,
    ...(subject ? { subject } : {})
  };
}
