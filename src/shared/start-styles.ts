/**
 * An element's style changes, told apart from the styles it arrived with (#4172). A basic element from Insert, and
 * theme content as placed, keep a copy of their first styles in `startStyles`; `styles` stays every rule in effect.
 * A change is a rule set, changed or taken away since: one equal to its starting value is none.
 */
import { TEXT_TOKEN_RE, canonicalStyleValue } from './styles';
import { backgroundAssetIds } from './background-image';
import type { GraphNode, ResponsiveStyles, StyleScopeKey, StyleValue } from './types';

/** One rule: the size-and-state key it is stored under, and its property. */
export interface StyleRule {
  key: StyleScopeKey;
  prop: string;
}

const same = (a: StyleValue | undefined, b: StyleValue | undefined) =>
  a === b || (a !== undefined && b !== undefined && JSON.stringify(canonicalStyleValue(a)) === JSON.stringify(canonicalStyleValue(b)));

const own = (rs: ResponsiveStyles | undefined, key: string, prop: string): StyleValue | undefined => {
  const sc = rs && Object.hasOwn(rs, key) ? rs[key as StyleScopeKey] : undefined;
  return sc && typeof sc === 'object' && Object.hasOwn(sc, prop) ? sc[prop] : undefined;
};

/** Whether the rule at `key` and `prop` differs from how the element started: set, changed or taken away. */
export function styleRuleChanged(styles: ResponsiveStyles | undefined, start: ResponsiveStyles | undefined, key: string, prop: string) {
  return !same(own(styles, key, prop), own(start, key, prop));
}

/** Every rule changed since the element started, in the order `styles` then `start` hold them. */
export function styleChanges(styles: ResponsiveStyles | undefined, start: ResponsiveStyles | undefined): StyleRule[] {
  const out: StyleRule[] = [];
  const seen = new Set<string>();
  for (const rs of [styles, start])
    for (const [key, sc] of Object.entries(rs ?? {}))
      for (const prop of Object.keys(sc ?? {})) {
        const id = `${key}\u0000${prop}`;
        if (seen.has(id)) continue;
        seen.add(id);
        if (styleRuleChanged(styles, start, key, prop)) out.push({ key: key as StyleScopeKey, prop });
      }
  return out;
}

/**
 * The changed rules as styles: each changed rule's value now, or `null` where a starting rule was taken away. Keyed
 * as `styles` is, so anything that counts or marks rules by size and state reads it in place of the stored styles.
 */
export function changedStyles(
  styles: ResponsiveStyles | undefined,
  start: ResponsiveStyles | undefined
): Partial<Record<StyleScopeKey, Record<string, StyleValue | null>>> | undefined {
  if (!start) return styles;
  const out: Partial<Record<StyleScopeKey, Record<string, StyleValue | null>>> = {};
  for (const { key, prop } of styleChanges(styles, start)) (out[key] ??= {})[prop] = own(styles, key, prop) ?? null;
  return Object.keys(out).length ? out : undefined;
}

/** How many rules changed since the element started. */
export function countStyleChanges(styles: ResponsiveStyles | undefined, start: ResponsiveStyles | undefined): number {
  return styleChanges(styles, start).length;
}

/** The site style a rule names, if any: a reference, or a text style written as its bare ID ("text.h2"). */
export function ruleToken(prop: string, value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const token = (value as { token?: unknown }).token;
    return typeof token === 'string' ? token : undefined;
  }
  return prop === 'textStyle' && typeof value === 'string' && TEXT_TOKEN_RE.test(value.trim()) ? value.trim() : undefined;
}

/** A node's starting styles, if it keeps any. */
export function startStylesOf(node: GraphNode | undefined): ResponsiveStyles | undefined {
  return node && 'startStyles' in node ? node.startStyles : undefined;
}

/**
 * Marks `node`'s styles as the ones it starts with, as a copy of their own: a node with no styles keeps none. A
 * placement is styled by its design and its overrides, a loop and a slot outlet by nothing, so none of them keeps any.
 */
export function withStartStyles<N extends GraphNode>(node: N): N {
  if (node.kind === 'instance' || node.kind === 'repeat' || node.kind === 'slot') return node;
  // A background picture is a library image, which the library replaces, crops and removes wherever it shows: layers
  // that show one stay a change of their own rather than a value a reset could bring back after the picture is gone.
  // Colour and gradient layers alone are kept as any other style.
  const start: ResponsiveStyles = {};
  for (const [key, sc] of Object.entries(node.styles ?? {})) {
    const kept = Object.entries(sc ?? {}).filter(([prop, v]) => prop !== 'backgroundImage' || !backgroundAssetIds(v).length);
    if (kept.length) start[key as StyleScopeKey] = structuredClone(Object.fromEntries(kept));
  }
  if (Object.keys(start).length) node.startStyles = start;
  else delete node.startStyles;
  return node;
}

/**
 * A node as the assistant reads it: its styles in effect, without what the editor keeps for itself: what it started
 * with (for the editor's reset) and whether it follows its tag's default (TextNode.followsDefault, #5386), which a
 * rebuild of its design keeps on its own.
 */
export function withoutStartStyles<N extends GraphNode>(node: N): N {
  if (!('startStyles' in node) && !('followsDefault' in node)) return node;
  const { startStyles: _start, ...rest } = node as N & { followsDefault?: true };
  void _start;
  delete rest.followsDefault;
  return rest as N;
}

/** Marks every node of a tree as starting with the styles it has (see withStartStyles). */
export function withStartTree<T extends { nodes: Record<string, GraphNode> }>(tree: T): T {
  for (const n of Object.values(tree.nodes)) withStartStyles(n);
  return tree;
}
