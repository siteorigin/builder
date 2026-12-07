import type { TokenDef } from './types';
import { STYLE_PROP_MAP, TEXT_VAR_SUFFIXES, tokenVar } from './styles';

/**
 * Site styles named inside a Style value's CSS text (#4530): `calc(var(--so-space-md) + 1rem)`, or a text style's one
 * metric, `var(--so-text-h1-size)`. The editor draws each as a chip of the style's name; the text stays plain CSS, so
 * the exported site reads the variable tokens.css defines, with no Builder runtime.
 */

/** One variable a site style writes: the style, and for a text style the metric it holds. */
export interface TokenVarTarget {
  id: string;
  group: string;
  metric?: string;
}

/**
 * Each variable the site's styles write, mapped back to the style that writes it. `tokenVar` turns every run of other
 * characters into one hyphen, so two ids can write the same name ("space.md" and "space-md"): such a name is left out,
 * since no chip could say which style it reads.
 */
export function tokenVarIndex(tokens: ReadonlyArray<Pick<TokenDef, 'id' | 'group'>>): Map<string, TokenVarTarget> {
  const out = new Map<string, TokenVarTarget>();
  const clashing = new Set<string>();
  const add = (name: string, target: TokenVarTarget) => {
    if (out.has(name)) clashing.add(name);
    else out.set(name, target);
  };
  for (const t of tokens) {
    const name = tokenVar(t.id);
    if (t.group === 'text') for (const k of TEXT_VAR_SUFFIXES) add(`${name}-${k}`, { id: t.id, group: t.group, metric: k });
    else add(name, { id: t.id, group: t.group });
  }
  for (const name of clashing) out.delete(name);
  return out;
}

/** The CSS text that reads a site style (or one metric of a text style) inside a value. */
export function tokenRefText(id: string, metric?: string): string {
  return `var(${tokenVar(id)}${metric ? `-${metric}` : ''})`;
}

/** A site style named in CSS text, and where: `from` and `to` span its whole `var(...)`. */
export interface TokenRefRange extends TokenVarTarget {
  from: number;
  to: number;
  name: string;
}

// A variable with no fallback: one with a fallback (`var(--so-header-offset, 4.5rem)`) is the theme's own, never a chip.
const REF_RE = /var\(\s*(--[A-Za-z0-9_-]+)\s*\)/gi;

/** Every site style a piece of CSS text reads, in order. A variable no site style writes stays text. */
export function findTokenRefs(text: string, index: ReadonlyMap<string, TokenVarTarget>): TokenRefRange[] {
  const out: TokenRefRange[] = [];
  for (const m of text.matchAll(REF_RE)) {
    const target = index.get(m[1]);
    if (target) out.push({ ...target, name: m[1], from: m.index, to: m.index + m[0].length });
  }
  return out;
}

/** Whether CSS text reads any site style by its variable. */
export function hasTokenRefs(text: string, index: ReadonlyMap<string, TokenVarTarget>): boolean {
  return findTokenRefs(text, index).length > 0;
}

/**
 * Why a text metric's value names a style the site doesn't have, or another metric: Size as `var(--so-text-h1-size)`
 * reads a text style the site has, by its size. Math around a variable is left to the CSS (its syntax is checked).
 */
export function metricRefError(
  propId: string,
  value: unknown,
  tokens: ReadonlyArray<Pick<TokenDef, 'id' | 'group'>> | ReadonlyMap<string, TokenVarTarget>
): string | null {
  const def = Object.hasOwn(STYLE_PROP_MAP, propId) ? STYLE_PROP_MAP[propId] : undefined;
  const metric = def?.tokenMetric;
  if (!def || !metric || typeof value !== 'string') return null;
  const name = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i.exec(value.trim())?.[1];
  if (!name) return null;
  const index = tokens instanceof Map ? (tokens as ReadonlyMap<string, TokenVarTarget>) : tokenVarIndex(tokens as TokenDef[]);
  // Custom property names are case-sensitive: `--SO-TEXT-H1-SIZE` is no variable the site writes.
  const target = index.get(name);
  return target?.metric === metric
    ? null
    : `${def.label} can follow a text style's ${metric.replace('-', ' ')}, and the site has no text style that writes ${name}.`;
}
