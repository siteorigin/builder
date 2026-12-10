/**
 * Which of a code component's parts sit inside which, read from its markup: the elements whose class takes a part's
 * class through the placement's hook (`so_o?.container`, `so_o["intro"]`, an item's `so_oi?.[id]?.card`) and the
 * elements around them. A placement that hides a part hides everything inside it, so whatever says what a section shows
 * (the Markdown copies, search, the checks) asks about a part and every part around it. A plain scan, not a parse, that
 * errs towards showing: an expression (`{...}`, in text or a tag) is skipped whole, only a `class` attribute names a
 * part, a component (`<Frame class={so_o?.intro}>`) is not taken to wrap what it holds in that class, and a part shown
 * in several places sits inside only what is around it in every one of them.
 */
import type { ComponentDefinition } from './types';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
/** A part named in a tag through the placement's hooks: `so_o?.x`, `so_o.x`, `so_o?.["x"]`, `so_oi?.[id]?.x`. */
const HOOK = /\bso_oi?\b(?:\?\.\[[^\]]*\])?(?:\?\.|\.)?(?:([A-Za-z_$][\w$]*)|\[\s*["']([^"']+)["']\s*\])/g;

const cache = new WeakMap<object, Map<string, string[]>>();

/** The end of the expression whose `{` is at `at`: past its matching `}`, quotes and nested braces skipped. */
function pastBraces(src: string, at: number): number {
  let depth = 0;
  let quote = '';
  for (let j = at; j < src.length; j++) {
    const c = src[j];
    if (quote) {
      if (c === '\\') j++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j + 1;
  }
  return src.length;
}

/** The values of a tag's `class` attributes (`class={...}`, `class="... {...}"`), from the text after its name. */
function classValues(body: string): string[] {
  const out: string[] = [];
  let j = 0;
  while (j < body.length) {
    const c = body[j];
    if (c === '{') {
      j = pastBraces(body, j);
      continue;
    }
    if (c === '"' || c === "'") {
      const end = body.indexOf(c, j + 1);
      j = end < 0 ? body.length : end + 1;
      continue;
    }
    const m = /^class\s*=\s*/.exec(body.slice(j, j + 40));
    if (m && (j === 0 || /\s/.test(body[j - 1]))) {
      const v = j + m[0].length;
      const q = body[v];
      const end = q === '{' ? pastBraces(body, v) : q === '"' || q === "'" ? body.indexOf(q, v + 1) + 1 || body.length : v;
      out.push(body.slice(v, end));
      j = Math.max(end, j + 1);
      continue;
    }
    j++;
  }
  return out;
}

/** The parts each part of `def` sits inside, outermost first, as its markup nests them; none for a part not found. */
export function codePartAncestors(def: Pick<ComponentDefinition, 'kind' | 'source' | 'parts'>): Map<string, string[]> {
  const hit = cache.get(def);
  if (hit) return hit;
  const out = new Map<string, string[]>();
  cache.set(def, out);
  if (def.kind !== 'code' || typeof def.source !== 'string') return out;
  const parts = new Set(Object.keys(def.parts ?? {}));
  const src = def.source.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  // Each open element, with the parts its class names (none for a component's tag: what it does with them is its own).
  const stack: Array<{ tag: string; parts: string[] }> = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    // An expression in the text ({#if a < b}, {'<div>'}) is never markup.
    if (c === '{') {
      i = pastBraces(src, i);
      continue;
    }
    if (c !== '<') {
      i++;
      continue;
    }
    const m = /^<(\/?)([A-Za-z][\w.:-]*)/.exec(src.slice(i, i + 80));
    if (!m) {
      i++;
      continue;
    }
    // The tag runs to the first > outside quotes and braces.
    let j = i + m[0].length;
    let quote = '';
    for (; j < src.length; j++) {
      const ch = src[j];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '{') j = pastBraces(src, j) - 1;
      else if (ch === '>') break;
    }
    const body = src.slice(i + m[0].length, j);
    const tag = m[2].toLowerCase();
    i = j + 1;
    if (m[1]) {
      // A closing tag closes back to its own element; one never opened is ignored.
      const at = stack.map((e) => e.tag).lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    const element = /^[a-z][\w-]*$/.test(m[2]) || tag === 'svelte:element';
    const named = classValues(body)
      .flatMap((v) => [...v.matchAll(HOOK)].map((h) => h[1] ?? h[2]))
      .filter((p): p is string => !!p && parts.has(p));
    const around = stack.flatMap((e) => e.parts);
    for (const p of named) {
      const here = around.filter((a) => a !== p);
      // Shown in several places: inside only what is around it in all of them.
      out.set(p, [...new Set(out.has(p) ? out.get(p)!.filter((a) => here.includes(a)) : here)]);
    }
    if (!body.trimEnd().endsWith('/') && !VOID.has(tag)) stack.push({ tag, parts: element ? named : [] });
  }
  return out;
}

/** `around` (outermost first, the part itself last) with every part the markup puts around each, outermost first. */
export function withEnclosingParts(def: Pick<ComponentDefinition, 'kind' | 'source' | 'parts'>, around: readonly string[]): string[] {
  const nesting = codePartAncestors(def);
  return [...new Set(around.flatMap((p) => [...(nesting.get(p) ?? []), p]))];
}
