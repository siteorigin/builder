import type { ContainerScope, ResponsiveScope, StyleScope, StyleState, StyleValue } from '@shared/types';
import { CONTAINER_SCOPES, STYLE_STATES, isContainerScope, parseStyleScopeKey } from '@shared/types';
import { BUCKET_ORDER, scopeAppliesAt } from '@shared/responsive-scopes';
import {
  SPACING_PAIRS,
  SELECTED_STATE_BOOST,
  STYLE_SHORTHANDS,
  cssCovers,
  cssNames,
  cssParts,
  cssRivals,
  isStateStyleProp,
  parseCustomCss,
  styleToCss,
  styleDeclOrder,
  withColumnSizes,
  wideOnlyStyle,
  type StyleLayer
} from '@shared/styles';
import { allSizesReach } from './style-source';

type Size = Exclude<ResponsiveScope, 'base'>;

/**
 * Why a rule takes no part, or loses, where the trace is read (#4605). `size`, `state`, `range` and `phones` say the rule
 * is for somewhere else; `beaten` names the rule that wins over it and how; `unwritten` is a column count the same rule's
 * column sizes replace, so the stylesheet never writes it.
 */
export type ProvenanceLoss =
  | { kind: 'size'; size: Size }
  | { kind: 'state'; state: StyleState }
  | { kind: 'range'; range: ContainerScope }
  | { kind: 'phones' }
  | { kind: 'unwritten'; by: string }
  | { kind: 'beaten'; by: ProvenanceEntry; how: 'selected' | 'stronger' | 'state' | 'narrower' | 'rival' | 'side' | 'later' };

/** One rule that sets the property, a property writing the same CSS (a rival), or a side or pair of it. */
export interface ProvenanceEntry {
  key: string;
  /** Which of the layers holds it. */
  layer: number;
  scope: StyleScope;
  state?: StyleState;
  /** The property the rule sets: the row's own, a rival writing the same CSS, or a spacing side or pair of it. */
  prop: string;
  value: StyleValue;
  /** It is the rule the element shows where the trace is read. */
  wins: boolean;
  /** For the winner of a spacing pair: the sides a rule for that side alone takes from it there. */
  losesSides?: string[];
  /** For a side of a spacing pair: it beats the winning pair on its side. */
  winsSide?: boolean;
  /** It is the value being edited: the edited layer, scope, state and property. */
  current: boolean;
  loss?: ProvenanceLoss;
}

export interface ProvenanceInput {
  prop: string;
  /** Every layer of rules on the element, weakest first, as the stylesheet writes them. */
  layers: Array<StyleLayer & { block?: number }>;
  /** Which of `layers` the controls edit, or -1. */
  ownLayer: number;
  /** The size or container width being edited, and the state. */
  scope: StyleScope;
  state: StyleState | null;
  /** The size the canvas shows: under All sizes, or in a container width, the trace is read there. */
  preview: Size;
  /**
   * The width range of the query container around the element as the canvas measures it, when no range is being
   * edited: that range's rules apply there too.
   */
  measuredRange?: ContainerScope;
}

const SIDE_OF: Record<string, string> = Object.fromEntries(
  Object.entries(SPACING_PAIRS).flatMap(([pair, sides]) => sides.map((side) => [side, pair]))
);
/** Each style property a composite or pair also sets, and the composites that set it. */
const LONGHANDS: Record<string, readonly string[]> = { ...STYLE_SHORTHANDS, ...SPACING_PAIRS };
const COMPOSITES_OF = (prop: string) => Object.keys(LONGHANDS).filter((c) => LONGHANDS[c].includes(prop));

/** Declarations within one rule, in the order the generator writes them (as `cascadeOf` reads it): the later one wins. */
const inRule = (a: string, b: string) => styleDeclOrder(a) - styleDeclOrder(b) || a.localeCompare(b);

/**
 * Where a rule's bucket is written (see BUCKET_ORDER): All sizes, then tablet and up, then each size's own block, then
 * the container widths, each after every size, in the order the stylesheet writes them.
 */
const bucketRank = (scope: StyleScope, tabletAndUp: boolean): number =>
  isContainerScope(scope)
    ? BUCKET_ORDER.container + CONTAINER_SCOPES.indexOf(scope)
    : tabletAndUp
      ? BUCKET_ORDER.tabletAndUp
      : BUCKET_ORDER[scope];

/** Whether CSS property `c` sets `atom`: the same, a shorthand of it, or a border width, style or colour for every side. */
const setsCss = (c: string, atom: string) => {
  if (cssCovers(c, atom)) return true;
  const each = /^border-(width|style|color)$/.exec(c);
  return !!each && atom.startsWith('border-') && atom.endsWith(`-${each[1]}`);
};
/** The value a rule's declarations give one CSS property, or undefined where it writes none. */
const declValue = (e: { prop: string; value: StyleValue }, name: string) => {
  const decls = e.prop === 'customCss' ? (typeof e.value === 'string' ? parseCustomCss(e.value).decls : []) : styleToCss(e.prop, e.value);
  const decl = decls.findLast((d) => d.slice(0, d.indexOf(':')).trim().toLowerCase() === name);
  return decl?.slice(decl.indexOf(':') + 1).trim();
};
/** A CSS property split, as far as it goes, into the longhands other rules can each set. */
const expand = (name: string): string[] => cssParts(name)?.flatMap(expand) ?? [name];

const rankAfter = (a: number[], b: number[]) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
};

/**
 * The rival property that beats the edited rule where `trace` was read (Column sizes over the Columns count for All
 * sizes, on a screen from tablet up), or undefined when nothing but the property itself does. Unsaid where Extra CSS
 * sets the tracks after that winner: a stronger rule's, or All sizes' own, which the stylesheet repeats after an All
 * sizes winner from tablet up (the trace does not follow that repeat).
 */
export function rivalShown(trace: readonly ProvenanceEntry[], prop: string): string | undefined {
  const loss = trace.find((e) => e.current)?.loss;
  if (loss?.kind !== 'beaten' || !cssRivals(prop).includes(loss.by.prop)) return undefined;
  const by = loss.by;
  const winner = trace.findIndex((e) => e.key === by.key);
  const overridden = trace.some(
    (e, i) =>
      e.prop === 'customCss' &&
      cssNames(e.prop, e.value).some((c) => cssCovers(c, 'grid-template-columns')) &&
      ((!e.loss && i < winner) || (!e.state && e.scope === 'base' && by.scope === 'base' && e.layer >= by.layer))
  );
  return overridden ? undefined : by.prop;
}

/**
 * Every stored rule that sets a style property on the element, or competes with it, in cascade order (the strongest
 * first), with the one the element shows marked and why each other takes no part or loses (#4605). The trace is read at
 * the edited size, or at the previewed one under All sizes and in a container width, in the edited state: a rule for
 * another size, state or container width is listed, for where it does apply. Ranked as `stateUnder` and the generated
 * stylesheet rank them: a selected rule over every resting one, then the stronger layer, the later stylesheet block, a
 * state rule over a resting one, a container width over a size over a tablet-and-up value over All sizes, the later
 * layer, and within one rule the declaration written later (a side after its pair, a grid template after a column
 * count, Custom CSS after every named property). Competing are the properties writing the same CSS (rivals, a composite
 * such as Gap or a spacing pair over its sides, Custom CSS that sets it), and for a composite, each of its parts, which
 * takes its part of the CSS where it outranks the composite.
 */
export function styleProvenance({ prop, layers, ownLayer, scope, state, preview, measuredRange }: ProvenanceInput): ProvenanceEntry[] {
  const range = isContainerScope(scope) ? scope : measuredRange;
  const size: Size = scope === 'base' || isContainerScope(scope) ? preview : (scope as Size);
  // The properties that write the same CSS: the row's own, its rivals, the composites that also set it, and Custom CSS
  // where it sets any of the same CSS properties.
  const channel = new Set([prop, ...cssRivals(prop), ...COMPOSITES_OF(prop)]);
  // For a composite (a spacing pair, Gap), its parts, which can each take their part of the CSS from it.
  const parts = (LONGHANDS[prop] ?? []).filter((p) => !channel.has(p));
  if (prop !== 'customCss') channel.add('customCss');
  const written = [...channel, ...parts].sort(inRule);
  // `css`: the CSS properties a rule's declarations set, for Custom CSS and the parts it can compete with.
  type Ranked = ProvenanceEntry & { rank: number[]; css?: string[] };
  const all: Ranked[] = [];
  layers.forEach((layer, index) => {
    const raw = layer.styles;
    if (!raw) return;
    const columnsWritten = withColumnSizes(raw);
    for (const [key, rules] of Object.entries(raw)) {
      const at = parseStyleScopeKey(key);
      if (!at || !rules) continue;
      for (const p of [...channel, ...parts]) {
        const value = (rules as Record<string, StyleValue | undefined>)[p];
        if (value === undefined) continue;
        if (at.state && !isStateStyleProp(p, at.state)) continue;
        // A multi-column value for all sizes is written for tablet and up, after the rules for every size.
        const bucket = bucketRank(at.scope, at.scope === 'base' && !at.state && wideOnlyStyle(p, value, layer.wideColumns));
        const rank = [
          at.state === 'selected' ? SELECTED_STATE_BOOST : 0,
          layer.strength,
          layer.block ?? 0,
          at.state ? 1 : 0,
          bucket,
          index,
          written.indexOf(p),
          // Between rules for different states (only one of which can apply), the stylesheet's own order.
          at.state ? STYLE_STATES.indexOf(at.state) : -1
        ];
        let loss: ProvenanceLoss | undefined;
        if ((columnsWritten as Record<string, Record<string, StyleValue> | undefined>)[key]?.[p] === undefined)
          loss = { kind: 'unwritten', by: cssRivals(p)[0] ?? p };
        else if (at.state && at.state !== state) loss = { kind: 'state', state: at.state };
        else if (isContainerScope(at.scope)) {
          if (at.scope !== range) loss = { kind: 'range', range: at.scope };
        } else if (at.scope !== 'base' && !scopeAppliesAt(at.scope, size)) loss = { kind: 'size', size: at.scope };
        else if (at.scope === 'base' && !allSizesReach(p, value, size, layer.wideColumns)) loss = { kind: 'phones' };
        all.push({
          key: `${index}:${key}:${p}`,
          layer: index,
          scope: at.scope,
          ...(at.state ? { state: at.state } : {}),
          prop: p,
          value,
          wins: false,
          current: index === ownLayer && at.scope === scope && (at.state ?? null) === state && p === prop,
          ...(loss ? { loss } : {}),
          rank
        });
      }
    }
  });
  // The trace is resolved one CSS property at a time (an atom): the longhands of what this property writes, with each
  // shorthand split into the parts other rules set on their own. Each rule holds the atoms where it is the strongest rule
  // that writes them; a rule that writes none of them (Custom CSS for something else) takes no part.
  const cssOf = (e: Ranked) => (e.css ??= cssNames(e.prop, e.value));
  const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  const ownProps = new Set([prop, ...cssRivals(prop), ...parts]);
  let own = [...new Set(all.filter((e) => ownProps.has(e.prop)).flatMap(cssOf))];
  // With no value of its own, a property's CSS is read from what covers it (Row gap under Gap).
  if (!own.length && prop !== 'customCss') {
    const written = all.filter((e) => e.prop !== 'customCss').flatMap(cssOf);
    own = written.some((c) => cssCovers(c, kebab)) ? [kebab] : [...new Set(written)];
  }
  type Atom = { name: string; rest?: boolean };
  const atoms: Atom[] = [];
  for (const t of own) {
    if (cssParts(t)) {
      atoms.push(...expand(t).map((name) => ({ name })));
      continue;
    }
    const subs = [...new Set(all.flatMap(cssOf).filter((c) => c !== t && setsCss(t, c)))];
    atoms.push(...subs.map((name) => ({ name })), { name: t, ...(subs.length ? { rest: true } : {}) });
  }
  // A rule touches an atom where it writes that CSS property or a shorthand of it; what of a shorthand its separately set
  // parts leave (`rest`) only the shorthand itself, or a wider one, writes.
  const seen = new Set<string>();
  for (let i = atoms.length - 1; i >= 0; i--)
    if (seen.has(atoms[i].name)) atoms.splice(i, 1);
    else seen.add(atoms[i].name);
  const touches = (e: Ranked, a: Atom) => cssOf(e).some((c) => setsCss(c, a.name));
  const touched = (e: Ranked) => atoms.filter((a) => touches(e, a));
  for (let i = all.length - 1; i >= 0; i--) if (!touched(all[i]).length) all.splice(i, 1);
  const applies = all.filter((e) => !e.loss);
  const strongest = (list: Ranked[]) =>
    list.reduce<Ranked | undefined>((best, e) => (!best || rankAfter(e.rank, best.rank) ? e : best), undefined);
  // The property's own rules and its rivals' replace one another whole, as the generator writes one of them: only the
  // strongest takes part per atom (a Horizontal stack under a Desktop Grid keeps no flex-direction of its own there).
  // Custom CSS is resolved one declaration at a time; and where other rules take every part of the leading rule, the
  // rest compete for what they write as any rule does (a Vertical stack's direction under a Grid that Custom CSS undoes).
  const wholeProps = new Set([prop, ...cssRivals(prop)].filter((p) => p !== 'customCss'));
  let lead = strongest(applies.filter((e) => wholeProps.has(e.prop)));
  const holderOf = (list: Ranked[]) => new Map(atoms.map((a) => [a, strongest(list.filter((e) => touches(e, a)))]));
  let contenders = applies.filter((e) => !wholeProps.has(e.prop) || e === lead);
  let holder = holderOf(contenders);
  if (lead && !atoms.some((a) => holder.get(a) === lead)) {
    lead = undefined;
    contenders = applies;
    holder = holderOf(contenders);
  }
  // A flex direction shows only where the display that wins lays out a flex box: under a grid, the rule that writes it
  // sets nothing the element shows.
  const direction = atoms.find((a) => a.name === 'flex-direction');
  const display = atoms.find((a) => a.name === 'display');
  const shown = display && holder.get(display) && declValue(holder.get(display)!, 'display');
  if (direction && shown !== undefined && !/flex/.test(shown)) {
    atoms.splice(atoms.indexOf(direction), 1);
    holder.delete(direction);
  }
  const held = atoms.filter((a) => holder.get(a));
  // How one rule beats another that applies here too.
  const how = (e: Ranked, by: Ranked): Extract<ProvenanceLoss, { kind: 'beaten' }>['how'] => {
    if (by.prop !== e.prop) return Object.hasOwn(SIDE_OF, by.prop) || Object.hasOwn(SIDE_OF, e.prop) ? 'side' : 'rival';
    if (by.rank[0] !== e.rank[0]) return 'selected';
    if (by.rank[1] !== e.rank[1]) return 'stronger';
    if (by.rank[2] !== e.rank[2]) return 'later';
    if (by.rank[3] !== e.rank[3]) return 'state';
    if (by.rank[4] !== e.rank[4]) return 'narrower';
    return 'later';
  };
  for (const e of contenders) {
    const mine = touched(e);
    if (!mine.length) continue;
    const won = mine.filter((a) => holder.get(a) === e);
    const takers = [...new Set(mine.filter((a) => holder.get(a) !== e).map((a) => holder.get(a)!))];
    if (!won.length) {
      const by = strongest(takers)!;
      e.loss = { kind: 'beaten', by, how: how(e, by) };
      continue;
    }
    // The rule that accounts for all of it is in effect; one that holds only part of it is in effect on that part.
    if (held.every((a) => mine.includes(a))) e.wins = true;
    else e.winsSide = true;
    if (takers.length) e.losesSides = [...new Set(takers.map((t) => t.prop))];
  }
  // Every other rule of the property loses to the one that leads, or to whatever takes all of it from that one.
  for (const e of applies)
    if (e !== lead && wholeProps.has(e.prop) && lead) {
      const by = lead.loss?.kind === 'beaten' ? (lead.loss.by as Ranked) : lead;
      e.loss = { kind: 'beaten', by, how: how(e, by) };
    }
  return all
    .sort((a, b) => (rankAfter(a.rank, b.rank) ? -1 : rankAfter(b.rank, a.rank) ? 1 : 0))
    .map(({ rank: _rank, css: _css, ...e }) => e);
}

/**
 * Whether a style row's trace is too plain to offer the provenance popover (#4605): nothing else takes part, or one
 * value of a layer that cannot be opened from here, under this one at the same size and state (which the row's
 * placeholder or reset already says). A value that can be gone to always offers the way there, except an untouched
 * part of the Text style set on this same layer, size and state while the Text style row shows (#5220): that row names
 * it already, so every one of its parts repeating the way there only fills the panel. `unset` says the edited layer
 * stores nothing for the row there, a value the trace cannot read (a binding) included.
 */
export function quietTrace(
  trace: ProvenanceEntry[],
  {
    prop,
    ownLayer,
    scope,
    state,
    canOpen,
    textStyleRow,
    unset
  }: {
    prop: string;
    ownLayer: number;
    scope: StyleScope;
    state: StyleState | null;
    canOpen: (layer: number) => boolean;
    textStyleRow: boolean;
    unset: boolean;
  }
): boolean {
  const others = trace.filter((e) => !e.current);
  if (!others.length) return true;
  if (others.length !== 1) return false;
  const [other] = others;
  if ((other.state ?? null) !== state) return false;
  if (other.layer !== ownLayer)
    return (
      !canOpen(other.layer) &&
      other.prop === prop &&
      (other.scope === scope || other.scope === 'base') &&
      !other.loss?.kind.match(/^(size|state|range|phones|unwritten)$/)
    );
  // The row is unset (its whole trace is the Text style) and takes the Text style's value where it is read.
  return (
    textStyleRow &&
    unset &&
    trace.length === 1 &&
    other.prop === 'textStyle' &&
    STYLE_SHORTHANDS.textStyle.includes(prop) &&
    other.scope === scope &&
    other.wins &&
    !other.loss
  );
}
