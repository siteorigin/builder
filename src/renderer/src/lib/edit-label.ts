import type { ElementRef, OwnerRef, ProjectState, StyleState, TokenGroup } from '@shared/types';
import { STATE_WORDS, STYLE_PROP_MAP } from '@shared/styles';
import { ownerLabel, refLabel, treeFor } from '@shared/model';
import { isVariableStyleKey, partVariable } from '@shared/part-variables';

/*
 * What History, Undo and Redo call a manual edit (#199): what was done, to which element, and where that element
 * is, so a long list of edits can be told apart: "Duplicate Split hero on Home", "Edit Heading on About",
 * "Set vertical padding for Logo in Header", "Delete Button in the Pricing card design". Each label is worked out
 * from the project as it was before the edit, by the action that knows what it acts on.
 */

/** Where an owner's elements are: "on Home", "in Header", "in the Pricing card design", "in the Posts layout". */
export function placeWords(state: ProjectState, owner: OwnerRef): string {
  if (owner.kind === 'page') return `on ${ownerLabel(state, owner).trim() || 'a page'}`;
  if (owner.kind === 'component') return `in the ${ownerLabel(state, owner)} design`;
  return `in ${owner.kind === 'template' || owner.kind === 'archive' ? 'the ' : ''}${ownerLabel(state, owner)}`;
}

/** An element (or a part of one) and where it is: "Split hero on Home", "Logo in Header". */
export function subjectWords(state: ProjectState, ref: ElementRef): string {
  const name = refLabel(state, ref);
  // The shared header's own root is the header itself, not "Header in Header".
  if (ref.owner.kind === 'shell' && name === ownerLabel(state, ref.owner))
    return `the shared ${ref.owner.id === 'footer' ? 'footer' : 'header'}`;
  return `${name} ${placeWords(state, ref.owner)}`;
}

/** A change to one element, `detail` going between it and its place: "Move Gallery up on Home", "Rename Heading to Intro on About". */
export function editLabel(state: ProjectState, verb: string, ref: ElementRef, detail?: string): string {
  return `${verb} ${refLabel(state, ref)}${detail ? ` ${detail}` : ''} ${placeWords(state, ref.owner)}`;
}

/** Something done to an element, or to `part` of it: "Reset styles for Heading on About", "Reset overrides for Title in Split hero on Home". */
export function forLabel(state: ProjectState, what: string, ref: ElementRef, part?: string): string {
  return `${what} for ${part ? `${part} in ` : ''}${subjectWords(state, ref)}`;
}

/** A style property's name as History says it: "vertical padding". */
export const styleWords = (property: string) => (STYLE_PROP_MAP[property]?.label ?? property).toLowerCase();

/**
 * A style property set on an element, or on `part` of it: "Set vertical padding for Split hero on Home". `value` is
 * what it was set to: none takes the element's own setting away ("Reset vertical padding for…"). `inState`: the change is
 * for an interactive state ("Set background on hover for…").
 */
export function styleLabel(
  state: ProjectState,
  property: string,
  ref: ElementRef,
  part?: string,
  value?: unknown,
  inState?: StyleState
): string {
  return forLabel(
    state,
    `${value === null ? 'Reset' : 'Set'} ${isVariableStyleKey(property) ? variableWords(state, ref, property) : styleWords(property)}${inState ? ` ${STATE_WORDS[inState]}` : ''}`,
    ref,
    part
  );
}

/** A code part's variable by the label its component declares ("copy width"), or its name where none does. */
function variableWords(state: ProjectState, ref: ElementRef, name: string): string {
  const node = treeFor(state, ref.owner)?.nodes[ref.nodeId];
  const def = node?.kind === 'instance' ? state.components[node.definitionId] : undefined;
  const v = Object.keys(def?.parts ?? {})
    .map((id) => partVariable(def, id, name))
    .find(Boolean);
  return v ? v.label.toLowerCase() : name;
}

/** The name of part `partId` of the placement `nodeId`, unless it is the placement's own root (which goes by the placement's name). */
export function partName(state: ProjectState, owner: OwnerRef, nodeId: string, partId: string | undefined): string | undefined {
  if (!partId || partId === 'root') return undefined;
  const node = treeFor(state, owner)?.nodes[nodeId];
  return node?.kind === 'instance' ? state.components[node.definitionId]?.parts?.[partId]?.label : undefined;
}

/** A field of a placement or of an element changed: "Edit Heading in Split hero on About", "Edit link of Button in Footer". */
export function fieldLabel(state: ProjectState, field: string, ref: ElementRef, of = false): string {
  return `Edit ${field} ${of ? 'of' : 'in'} ${subjectWords(state, ref)}`;
}

/** The words for an element's content fields other than its text. */
const FIELD_WORDS: Record<string, string> = {
  iconPosition: 'icon position',
  ariaLabel: 'accessible name',
  collapseEmpty: 'empty hiding',
  appear: 'entrance',
  appearStagger: 'entrance stagger',
  webmcpToolName: 'agent tool name',
  webmcpToolDescription: 'agent tool description'
};

/** A content field of an element changed: its text is the element itself ("Edit Heading on About"), any other field is named ("Edit link of Button on Home"). */
export function contentLabel(state: ProjectState, field: string, ref: ElementRef): string {
  return field === 'text' || field === 'label' ? editLabel(state, 'Edit', ref) : fieldLabel(state, FIELD_WORDS[field] ?? field, ref, true);
}

/** An element at the top of `owner`'s tree, as a reference to name it by. */
export const refTo = (owner: OwnerRef, nodeId: string): ElementRef => ({ owner, instancePath: [], nodeId });

/**
 * What each kind of site style is called after its name (#6140), and the words that already say it: a style is named
 * by its kind as well as its name, since a theme uses the same names in several groups ("Small" spacing, corners,
 * shadow and text style), and a color's name ("Brand") need not say it is one.
 */
const STYLE_KINDS: Record<TokenGroup, { kind: string; says: string[] }> = {
  color: { kind: 'color', says: ['color', 'colors', 'colour', 'colours'] },
  font: { kind: 'font', says: ['font', 'fonts'] },
  text: { kind: 'text style', says: ['style', 'styles'] },
  space: { kind: 'spacing', says: ['spacing', 'space', 'gap', 'gutter', 'width'] },
  container: { kind: 'page width', says: ['width', 'gutter', 'columns'] },
  radius: { kind: 'corners', says: ['corner', 'corners', 'radius'] },
  shadow: { kind: 'shadow', says: ['shadow', 'shadows'] },
  border: { kind: 'border', says: ['border', 'borders'] }
};

/**
 * A site style as History names it: its name with its kind after it, "Brand color", "Small spacing", "Heading 1 text
 * style", unless a whole word of the name already says the kind ("Body font", "Button corners", "Grid gutter"). Only
 * the words of the style's own group count, so the color "Border" is "Border color". A text style named "… text" takes
 * only "style". A group with no kind leaves the name as it is.
 */
export function styleName(label: string, group: TokenGroup | undefined): string {
  const name = label.trim();
  const kind = group && Object.hasOwn(STYLE_KINDS, group) ? STYLE_KINDS[group] : undefined;
  if (!kind) return name;
  const words = name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.some((w) => kind.says.includes(w))) return name;
  if (group === 'text' && /(?:^|[^\p{L}\p{N}])text$/iu.test(name)) return `${name} style`;
  return name ? `${name} ${kind.kind}` : kind.kind;
}
