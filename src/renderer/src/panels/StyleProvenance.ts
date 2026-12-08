import type { StyleScope, StyleState, StyleValue } from '@shared/types';
import { isContainerScope } from '@shared/types';
import { CONTAINER_SCOPE_LABEL, CONTAINER_SCOPE_RANGE, SPACING_PAIRS, STATE_WORDS } from '@shared/styles';
import type { ProvenanceEntry, ProvenanceLoss } from '../lib/style-provenance';

const SIZE_NAME = { base: 'All sizes', phone: 'Phone', tablet: 'Tablet', desktop: 'Desktop' } as const;

/** Where a rule is for: "All sizes", "Desktop", "Narrow container". */
export const whereName = (scope: StyleScope) => (isContainerScope(scope) ? CONTAINER_SCOPE_LABEL[scope] : SIZE_NAME[scope]);

/** Where a provenance row can take the author: a scope and state of a layer, and the property to focus there. */
export interface ProvenanceTarget {
  scope: StyleScope;
  state?: StyleState;
  prop: string;
}

/** A layer of rules as the provenance popover names it, and how to edit it when it is not the one being edited. */
export interface ProvenanceLayerInfo {
  name: string;
  /** Opens this layer for editing at a scope and state, with the property focused. Absent: it cannot be edited from here. */
  open?: (to: ProvenanceTarget) => void;
}

export interface ProvenanceWords {
  /** The row's property. */
  prop: string;
  /** A property's name ("Padding top"). */
  propName: (prop: string) => string;
  /** A value as the controls describe it. */
  value: (prop: string, value: StyleValue) => string;
  /** A layer's name ("This element", "Component design"). */
  layerName: (layer: number) => string;
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** A state's rule as a noun: "the hover rule", "the pressed rule". */
const STATE_RULE: Record<StyleState, string> = {
  groupHover: 'group hover',
  groupFocus: 'group focus',
  hover: 'hover',
  selected: 'selected',
  focus: 'focus',
  active: 'pressed'
};

/** A popover row: the fields of a menu item (components/ui MenuItem) these rows use. */
export interface ProvenanceItem {
  id?: string;
  heading?: string;
  label?: string;
  hint?: string;
  badge?: string;
  description?: string;
  info?: boolean;
  muted?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  onSelect?: () => void;
}

/** What the browser computes for the CSS a rule writes, each property by name. */
export type ComputedValues = Array<{ name: string; value: string }>;

/** Plain words for why a rule takes no part, or loses, where the trace is read. */
export function lossText(loss: ProvenanceLoss, entry: ProvenanceEntry, w: ProvenanceWords): string {
  switch (loss.kind) {
    case 'size':
      return `Applies only to ${SIZE_NAME[loss.size].toLowerCase()} screens`;
    case 'state':
      return `Applies only ${STATE_WORDS[loss.state]}`;
    case 'range':
      return `Applies only where the container is ${CONTAINER_SCOPE_RANGE[loss.range]}`;
    case 'phones':
      return 'Applies from tablet up, so phones skip it';
    case 'unwritten':
      return `Never written: ${w.propName(loss.by)} for all sizes replaces it`;
    case 'beaten': {
      const by = loss.by;
      switch (loss.how) {
        case 'rival':
          return `Overridden by ${w.propName(by.prop)}, which sets the same CSS`;
        case 'side':
          return `Overridden by ${w.propName(by.prop)} on this side`;
        case 'selected':
          return 'Overridden by the selected rule, which outweighs every other state';
        case 'stronger':
          return `Overridden by ${lower(w.layerName(by.layer))}, which is stronger`;
        case 'state':
          return `Overridden by the ${by.state ? STATE_RULE[by.state] : 'state'} rule`;
        case 'narrower':
          return by.scope === 'base'
            ? 'Overridden by a value written for tablet and up'
            : `Overridden by the narrower ${whereName(by.scope)} rule`;
        default:
          return by.layer !== entry.layer
            ? `Overridden by ${lower(w.layerName(by.layer))}, which comes later`
            : `Overridden by ${w.propName(by.prop)}, written later`;
      }
    }
  }
}

/**
 * The provenance popover's rows (#4605): each layer's rules under its name, strongest layer first and each rule in
 * cascade order, the one in effect marked and every other with why it takes no part or loses; then what the browser
 * computes. A rule in the layer and scope being edited, or in a layer that cannot be edited from here, is a fact;
 * every other rule is an action that goes to it (`go`).
 */
export function provenanceItems({
  entries,
  words,
  layers,
  editable,
  go,
  computed
}: {
  entries: ProvenanceEntry[];
  words: ProvenanceWords;
  layers: ProvenanceLayerInfo[];
  /** Whether a rule can be gone to: in the edited layer, or in one that opens. */
  editable: (entry: ProvenanceEntry) => boolean;
  go: (entry: ProvenanceEntry) => void;
  /** What the browser computes on the canvas, once measured; null when it could not be, undefined while waiting. */
  computed?: ComputedValues | null;
}): ProvenanceItem[] {
  const items: ProvenanceItem[] = [];
  // A spacing pair's sides, or a composite's parts (Gap's row and column gaps).
  const spacing = Object.hasOwn(SPACING_PAIRS, words.prop);
  const part = spacing ? 'side' : 'part';
  let heading: number | null = null;
  for (const e of entries) {
    if (e.layer !== heading) {
      heading = e.layer;
      items.push({ heading: layers[e.layer]?.name ?? words.layerName(e.layer), id: `layer-${e.layer}-${e.key}` });
    }
    const where = `${whereName(e.scope)}${e.state ? ` ${STATE_WORDS[e.state]}` : ''}`;
    const label = e.prop === words.prop ? where : `${words.propName(e.prop)}, ${lower(where)}`;
    const value = words.value(e.prop, e.value);
    const note = e.loss
      ? lossText(e.loss, e, words)
      : e.losesSides?.length
        ? `${e.losesSides.map(words.propName).join(' and ')} ${e.losesSides.length > 1 ? `win on their ${part}s` : `wins on its ${part}`}`
        : e.winsSide
          ? `Wins on its ${part}`
          : undefined;
    const description = [e.current ? 'Being edited' : undefined, note].filter(Boolean).join('. ') || undefined;
    const badge = e.wins ? 'In effect' : e.winsSide ? `In effect on its ${part}` : undefined;
    const open = !e.current && editable(e);
    items.push({
      id: e.key,
      label,
      hint: value,
      badge,
      description,
      muted: !!e.loss,
      disabled: !open,
      ariaLabel: `${label}, ${value}${badge ? `, ${badge.toLowerCase()}` : ''}`,
      onSelect: open ? () => go(e) : undefined
    });
  }
  items.push({ heading: 'In the browser', id: 'browser' });
  if (!entries.some((e) => e.wins || e.winsSide))
    items.push({ info: true, id: 'defaults', label: 'Nothing here sets it: the theme’s styles or the browser’s default apply' });
  // One row per CSS property the winning rule writes (a stack's display and direction), each by its own name.
  if (computed?.length)
    for (const c of computed)
      items.push({ info: true, id: `computed-${c.name}`, label: computed.length > 1 ? c.name : 'Computed value', hint: c.value || 'None' });
  else items.push({ info: true, id: 'computed', label: 'Computed value', hint: computed === undefined ? 'Measuring…' : 'Not measured' });
  return items;
}
