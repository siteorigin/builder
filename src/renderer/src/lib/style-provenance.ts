import type { ContainerScope, ResponsiveScope, StyleScope, StyleState, StyleValue } from '@shared/types';
import { STYLE_STATES, isContainerScope, parseStyleScopeKey } from '@shared/types';
import {
  SPACING_PAIRS,
  SELECTED_STATE_BOOST,
  STYLE_SHORTHANDS,
  cssCovers,
  cssNames,
  cssNamesOverlap,
  cssRivals,
  isStateStyleProp,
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

/** Where a rule's bucket is written: All sizes, then tablet and up, then each size's own block, then container widths. */
const BUCKET: Record<string, number> = { base: 0, wide: 0.5, phone: 1, tablet: 1.1, desktop: 1.2 };
/** Container width rules, after every size, in the order the stylesheet writes them. */
const CONTAINER_BUCKET: Record<ContainerScope, number> = { 'cq-narrow': 2, 'cq-medium': 2.1, 'cq-wide': 2.2 };

const rankAfter = (a: number[], b: number[]) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
};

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
  type Ranked = ProvenanceEntry & { rank: number[]; partial?: boolean; css?: string[] };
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
        const isCustom = p === 'customCss' && prop !== 'customCss';
        if (at.state && !isStateStyleProp(p, at.state)) continue;
        // A multi-column value for all sizes is written for tablet and up, after the rules for every size.
        const bucket = isContainerScope(at.scope)
          ? CONTAINER_BUCKET[at.scope]
          : at.scope === 'base' && !at.state && wideOnlyStyle(p, value, layer.wideColumns)
            ? BUCKET.wide
            : BUCKET[at.scope];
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
        } else if (at.scope !== 'base' && at.scope !== size) loss = { kind: 'size', size: at.scope };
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
          rank,
          ...(isCustom ? { css: cssNames(p, value) } : {})
        });
      }
    }
  });
  // Custom CSS against the CSS this property writes where it applies (any of its rules, when none applies): one that
  // sets none of it takes no part, one that sets all of it competes whole, and one that sets some of it (a row gap,
  // beside Gap) takes that part, as a composite's parts do.
  const ownCss = (list: Ranked[]) => [...new Set(list.filter((e) => e.prop !== 'customCss').flatMap((e) => cssNames(e.prop, e.value)))];
  const applying = ownCss(all.filter((e) => !e.loss && channel.has(e.prop)));
  const names = applying.length ? applying : ownCss(all.filter((e) => channel.has(e.prop)));
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i];
    if (e.prop !== 'customCss' || prop === 'customCss') continue;
    const css = e.css ?? [];
    if (!names.length || !cssNamesOverlap(css, names)) all.splice(i, 1);
    else if (!names.every((n) => css.some((c) => cssCovers(c, n)))) e.partial = true;
  }
  const applies = all.filter((e) => !e.loss);
  const strongest = (list: Ranked[]) =>
    list.reduce<Ranked | undefined>((best, e) => (!best || rankAfter(e.rank, best.rank) ? e : best), undefined);
  const whole = (e: Ranked) => channel.has(e.prop) && !e.partial;
  const winner = strongest(applies.filter(whole));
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
  for (const e of applies) if (e !== winner && whole(e) && winner) e.loss = { kind: 'beaten', by: winner, how: how(e, winner) };
  // Each part of a composite, and each rule of Custom CSS that sets only part of the property: a rule takes its part
  // where it outranks the composite and every other part-rule that sets the same CSS; otherwise it loses to the
  // strongest of those.
  const pieces = applies.filter((e) => parts.includes(e.prop) || e.partial);
  const cssOf = (e: Ranked) => e.css ?? cssNames(e.prop, e.value);
  for (const e of pieces) {
    const over = strongest(pieces.filter((o) => o !== e && cssNamesOverlap(cssOf(o), cssOf(e)) && rankAfter(o.rank, e.rank)));
    if (over) e.loss = { kind: 'beaten', by: over, how: how(e, over) };
    else if (winner && !rankAfter(e.rank, winner.rank)) e.loss = { kind: 'beaten', by: winner, how: how(e, winner) };
    else {
      e.winsSide = true;
      if (winner) winner.losesSides = [...new Set([...(winner.losesSides ?? []), e.prop])];
    }
  }
  // A part-rule beaten by one that is itself beaten names who holds the part in the end.
  for (const e of pieces) {
    let by = e.loss?.kind === 'beaten' ? (e.loss.by as Ranked) : undefined;
    for (let n = 0; by && !by.winsSide && by !== winner && by.loss?.kind === 'beaten' && n < 8; n++) by = by.loss.by as Ranked;
    if (by && e.loss?.kind === 'beaten' && by !== e.loss.by) e.loss = { kind: 'beaten', by, how: how(e, by) };
  }
  if (winner) {
    // A composite every part of which is taken by its own rule sets nothing the element shows.
    const taken = new Set(winner.losesSides);
    const allTaken = parts.length > 0 && winner.prop === prop && parts.every((p) => taken.has(p));
    if (allTaken) {
      const by = strongest(applies.filter((e) => e.winsSide && parts.includes(e.prop)))!;
      winner.loss = { kind: 'beaten', by, how: 'side' };
      delete winner.losesSides;
    } else winner.wins = true;
  }
  return all.sort((a, b) => (rankAfter(a.rank, b.rank) ? -1 : rankAfter(b.rank, a.rank) ? 1 : 0)).map(({ rank: _rank, ...e }) => e);
}
