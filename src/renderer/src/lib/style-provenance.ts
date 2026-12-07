import type { ContainerScope, ResponsiveScope, StyleScope, StyleState, StyleValue } from '@shared/types';
import { isContainerScope, parseStyleScopeKey } from '@shared/types';
import {
  SPACING_PAIRS,
  SELECTED_STATE_BOOST,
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
  | { kind: 'beaten'; by: ProvenanceEntry; how: 'stronger' | 'state' | 'narrower' | 'rival' | 'side' | 'later' };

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
}

const SIDE_OF: Record<string, string> = Object.fromEntries(
  Object.entries(SPACING_PAIRS).flatMap(([pair, sides]) => sides.map((side) => [side, pair]))
);

/** Declarations within one rule, in the order the generator writes them (as `cascadeOf` reads it): the later one wins. */
const inRule = (a: string, b: string) => styleDeclOrder(a) - styleDeclOrder(b) || a.localeCompare(b);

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
 * layer, and within one rule the declaration written later (a side after its pair, a grid template after a column count).
 */
export function styleProvenance({ prop, layers, ownLayer, scope, state, preview }: ProvenanceInput): ProvenanceEntry[] {
  const range = isContainerScope(scope) ? scope : undefined;
  const size: Size = scope === 'base' || range ? preview : (scope as Size);
  const pairOf = SIDE_OF[prop];
  // The properties that write the same CSS: the row's own, its rivals, and for a side, the pair that also sets it.
  const channel = new Set([prop, ...cssRivals(prop), ...(pairOf ? [pairOf] : [])]);
  // For a pair, its sides, which can each take one side from it.
  const sides = SPACING_PAIRS[prop] ?? [];
  const written = [...channel, ...sides].sort(inRule);
  type Ranked = ProvenanceEntry & { rank: number[] };
  const all: Ranked[] = [];
  layers.forEach((layer, index) => {
    const raw = layer.styles;
    if (!raw) return;
    const columnsWritten = withColumnSizes(raw);
    for (const [key, rules] of Object.entries(raw)) {
      const at = parseStyleScopeKey(key);
      if (!at || !rules) continue;
      for (const p of [...channel, ...sides]) {
        const value = (rules as Record<string, StyleValue | undefined>)[p];
        if (value === undefined) continue;
        if (at.state && !isStateStyleProp(p, at.state)) continue;
        // A multi-column value for all sizes is written for tablet and up, after the rules for every size.
        const scopeRank =
          at.scope === 'base' ? (at.state ? 0 : wideOnlyStyle(p, value, layer.wideColumns) ? 0.5 : 0) : isContainerScope(at.scope) ? 2 : 1;
        const rank = [
          at.state === 'selected' ? SELECTED_STATE_BOOST : 0,
          layer.strength,
          layer.block ?? 0,
          at.state ? 1 : 0,
          scopeRank,
          index,
          written.indexOf(p)
        ];
        let loss: ProvenanceLoss | undefined;
        if (at.state && at.state !== state) loss = { kind: 'state', state: at.state };
        else if (isContainerScope(at.scope)) {
          if (at.scope !== range) loss = { kind: 'range', range: at.scope };
        } else if (at.scope !== 'base' && at.scope !== size) loss = { kind: 'size', size: at.scope };
        else if (at.scope === 'base' && !allSizesReach(p, value, size, layer.wideColumns)) loss = { kind: 'phones' };
        if (!loss && (columnsWritten as Record<string, Record<string, StyleValue> | undefined>)[key]?.[p] === undefined)
          loss = { kind: 'unwritten', by: cssRivals(p)[0] ?? p };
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
  const applies = all.filter((e) => !e.loss);
  let winner: Ranked | undefined;
  for (const e of applies) if (channel.has(e.prop) && (!winner || rankAfter(e.rank, winner.rank))) winner = e;
  if (winner) winner.wins = true;
  // How the winner beats a rule that applies here too.
  const how = (e: Ranked, by: Ranked): Extract<ProvenanceLoss, { kind: 'beaten' }>['how'] => {
    if (by.prop !== e.prop && channel.has(e.prop) && channel.has(by.prop))
      return Object.hasOwn(SIDE_OF, by.prop) || Object.hasOwn(SPACING_PAIRS, by.prop) ? 'side' : 'rival';
    for (let i = 0; i < 3; i++) if (by.rank[i] !== e.rank[i]) return 'stronger';
    if (by.rank[3] !== e.rank[3]) return 'state';
    if (by.rank[4] !== e.rank[4]) return 'narrower';
    return 'later';
  };
  for (const e of applies) {
    if (e === winner) continue;
    if (!channel.has(e.prop)) {
      // A side of the pair: it takes its side when it outranks the winning pair (or nothing of the pair applies).
      if (!winner || rankAfter(e.rank, winner.rank)) {
        const rival = applies.find((o) => o !== e && o.prop === e.prop && rankAfter(o.rank, e.rank));
        if (rival) e.loss = { kind: 'beaten', by: rival, how: how(e, rival) };
        else {
          e.winsSide = true;
          if (winner) winner.losesSides = [...(winner.losesSides ?? []), e.prop];
        }
      } else e.loss = { kind: 'beaten', by: winner, how: how(e, winner) };
      continue;
    }
    if (winner) e.loss = { kind: 'beaten', by: winner, how: how(e, winner) };
  }
  if (winner?.losesSides) winner.losesSides = [...new Set(winner.losesSides)];
  return all.sort((a, b) => (rankAfter(a.rank, b.rank) ? -1 : rankAfter(b.rank, a.rank) ? 1 : 0)).map(({ rank: _rank, ...e }) => e);
}
