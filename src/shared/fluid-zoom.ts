/**
 * WCAG 1.4.4 (resize text) checks for a fluid `clamp()` font size, run as an owner edits one: a largest size more than
 * 2.5 times the smallest keeps text from reaching 200% at any zoom, and a preferred size with no positive rem part
 * ignores the reader's own root font size, so zooming and their setting change nothing.
 */
import type { TokenDef } from './types';
import { followedText, textMetrics, tokenVar, TEXT_VAR_SUFFIXES } from './styles';

/** The largest the biggest size of a fluid size may be, as a multiple of its smallest. */
export const FLUID_MAX_RATIO = 2.5;

export interface FluidZoomIssue {
  /** An error keeps text from being resizable to 200%; a warning leaves the size ignoring the reader's font size. */
  level: 'error' | 'warning';
  message: string;
  /** A bound or preferred size that would pass, as CSS. */
  suggestion: string;
}

const PX_PER: Record<string, number> = { px: 1, rem: 16, em: 16 };
const num = (n: number) => String(Math.round(n * 100) / 100);

/** Splits at top-level commas, or null when the parentheses do not balance. */
const splitArgs = (s: string): string[] | null => {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return null;
    else if (c === ',' && depth === 0) {
      out.push(s.slice(from, i));
      from = i + 1;
    }
  }
  if (depth !== 0) return null;
  out.push(s.slice(from));
  return out.map((x) => x.trim());
};

/** Finds the value of a `--so-*` variable among the tokens, a text style's metric included; null when unknown. */
export function tokenVarValue(tokens: TokenDef[], name: string): string | null {
  for (const t of tokens) {
    if (t.group === 'text') {
      for (const k of TEXT_VAR_SUFFIXES) {
        if (`${tokenVar(t.id)}-${k}` !== name) continue;
        const m = textMetrics(tokens, t.id);
        const v = m ? ({ size: m.size, 'line-height': m.lineHeight, tracking: m.tracking } as Record<string, unknown>)[k] : null;
        return typeof v === 'string' ? v : null;
      }
    } else if (tokenVar(t.id) === name) {
      const v = followedText(tokens, t.id);
      return v || null;
    }
  }
  return null;
}

/** Replaces each `var(--x)` with what it holds, chains included; null when one cannot be resolved or loops. */
function resolveVars(value: string, lookup: (name: string) => string | null, depth = 0): string | null {
  if (depth > 10) return null;
  let failed = false;
  const out = value.replace(/var\(\s*(--[a-z0-9_-]+)\s*(?:,((?:[^()]|\([^()]*\))*))?\)/gi, (_m, name: string, fallback?: string) => {
    const v = lookup(name) ?? (fallback?.trim() || null);
    const r = v === null ? null : resolveVars(v, lookup, depth + 1);
    if (r === null) failed = true;
    return r ?? '';
  });
  return failed ? null : out;
}

/** A sum of rem, em, px and vw terms as pixels without the window and the rem it holds; null for anything else. */
function terms(expr: string): { px: number; rem: number; vw: number; hasVw: boolean } | null {
  let s = expr.replace(/\s+/g, '').toLowerCase();
  // calc(...) around a sum is still a sum.
  const calc = /^calc\((.*)\)$/.exec(s);
  if (calc) s = calc[1];
  const re = /([+-]?)(\d*\.?\d+)(rem|em|px|[sld]?vw)/y;
  let px = 0;
  let rem = 0;
  let vw = 0;
  let hasVw = false;
  let at = 0;
  while (at < s.length) {
    re.lastIndex = at;
    const m = re.exec(s);
    if (!m || (at > 0 && !m[1])) return null;
    const n = parseFloat(m[2]) * (m[1] === '-' ? -1 : 1);
    if (m[3].endsWith('vw')) ((vw += n), (hasVw = true));
    else {
      px += n * PX_PER[m[3]];
      if (m[3] !== 'px') rem += n;
    }
    at = re.lastIndex;
  }
  return at ? { px, rem, vw, hasVw } : null;
}

/**
 * What stops a size from resizing with the reader. Empty for a size that is not a fluid clamp() of rem, em, px and vw
 * terms, and for one that passes. `lookup` gives the value of a CSS variable the size reads (see `tokenVarValue`).
 */
export function fluidZoomIssues(value: string, lookup: (name: string) => string | null = () => null): FluidZoomIssue[] {
  // Each pass resolves the innermost variables, so a fallback that itself holds a variable gets there too.
  let resolved: string | null = value.trim();
  for (let i = 0; resolved && /var\(/i.test(resolved) && i < 10; i++) resolved = resolveVars(resolved, lookup);
  if (resolved && /var\(/i.test(resolved)) resolved = null;
  const m = resolved && /^clamp\((.*)\)$/i.exec(resolved);
  const args = m ? splitArgs(m[1]) : null;
  if (!args || args.length !== 3) return [];
  const [lo, mid, hi] = args.map(terms);
  if (!lo || !mid || !hi || lo.hasVw || hi.hasVw) return [];
  const issues: FluidZoomIssue[] = [];
  if (lo.px > 0 && hi.px > lo.px * FLUID_MAX_RATIO + 1e-6) {
    const safe = lo.px * FLUID_MAX_RATIO;
    issues.push({
      level: 'error',
      message: `The largest size (${num(hi.px)}px) is more than ${FLUID_MAX_RATIO}× the smallest (${num(lo.px)}px), so text cannot reach 200% of its size when a reader zooms (WCAG 1.4.4).`,
      suggestion: `${Math.floor((safe / 16) * 10000) / 10000}rem`
    });
  }
  if (mid.rem <= 0) {
    const base = lo.px > 0 ? lo.px : 16;
    const slope = mid.vw > 0 ? mid.vw : 1;
    issues.push({
      level: 'warning',
      message:
        'The size in between has no rem part, so it ignores the reader’s own font size setting and does not grow when they enlarge it (WCAG 1.4.4).',
      suggestion: `${num(base / 16)}rem + ${num(slope)}vw`
    });
  }
  return issues;
}

/** The same check for a size read against a project's tokens, so a size that follows other styles is checked as it renders. */
export const fluidZoomIssuesFor = (tokens: TokenDef[], value: string): FluidZoomIssue[] =>
  fluidZoomIssues(value, (name) => tokenVarValue(tokens, name));
