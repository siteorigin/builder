import type { ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';
import { selectedVariants } from '@shared/variants';
import { generateTokensCss } from '@generator/index';
import { getTheme } from '@catalogue/index';
import { agentProps, inheritedProps } from './context';

/**
 * A read-only design reference of a theme's code component (#3447): its markup and its CSS, each read a page at a time
 * within an allowance of its own, the site's token values that CSS uses, and a named placement's choices and style
 * overrides. It goes to every run, Developer mode or not: the themes are SiteOrigin's own, and a run asked for a
 * section "like the Features one", or to rebuild a theme section as the author's own design, needs to see how it is
 * built. A project's own code is never read here: its source stays behind Developer mode (read_source).
 */

/** What one result holds of each, in characters of JSON text, so neither crowds out the other. */
export const REFERENCE_ALLOWANCE = { markup: 8000, css: 7000, tokens: 2500, placement: 2000 } as const;

export type ReferenceSection = 'markup' | 'css';

/** Whether `def` is a theme's code component, whose design reference any run may read. */
export function hasDesignReference(def: ComponentDefinition | undefined): def is ComponentDefinition {
  return !!def && def.kind === 'code' && def.owner === 'theme' && typeof def.source === 'string';
}

/**
 * A component's Svelte source split into its markup (the template, in source order, its top-level script blocks left
 * out: the contract already says what it takes) and its CSS (the top-level style block's content).
 */
export function splitComponentSource(source: string): { markup: string; css: string } {
  const css: string[] = [];
  const markup = source
    .replace(/^<script\b[^>]*>[\s\S]*?^<\/script>[ \t]*\n?/gm, '')
    .replace(/^<style\b[^>]*>([\s\S]*?)^<\/style>[ \t]*\n?/gm, (_m, body: string) => {
      css.push(body);
      return '';
    });
  return { markup: markup.replace(/^\s*\n/, '').trimEnd(), css: dedent(css.join('\n')).trim() };
}

/** Text indented one tab throughout (a style block's body), moved back by that tab. */
function dedent(text: string): string {
  const lines = text.split('\n');
  return lines.every((l) => !l.trim() || l.startsWith('\t')) ? lines.map((l) => l.slice(1)).join('\n') : text;
}

/** The JSON text length of a string, as a tool result counts it. */
const jsonLength = (s: string) => JSON.stringify(s).length - 2;

/**
 * One page of `text` from `offset`: as much as `room` holds as JSON text, ended at a line break when one falls in its
 * last fifth, never between the halves of a surrogate pair, and always moving on.
 */
export function textPage(text: string, offset: number, room: number): { text: string; offset: number; total: number; next: number | null } {
  const total = text.length;
  const start = Math.min(Math.max(0, offset), total);
  let end = start;
  let used = 0;
  while (end < total) {
    const step = text.codePointAt(end)! > 0xffff ? 2 : 1;
    const size = jsonLength(text.slice(end, end + step));
    if (used + size > room && end > start) break;
    used += size;
    end += step;
  }
  if (end < total) {
    const nl = text.lastIndexOf('\n', end - 1);
    if (nl >= start + Math.floor(((end - start) * 4) / 5)) end = nl + 1;
  }
  return { text: text.slice(start, end), offset: start, total, next: end < total ? end : null };
}

/** Every custom property a CSS text reads with var(), fallbacks' own included. */
function varsRead(css: string): Set<string> {
  return new Set([...css.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]));
}

/**
 * The custom properties a stylesheet declares, each with the rule it is declared in (`:root`, a class, or a media
 * query's rule), in source order. Comments are skipped; a rule's prelude is the text since the last brace or semicolon.
 */
function declaredVars(css: string): { name: string; value: string; where: string }[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: { name: string; value: string; where: string }[] = [];
  const stack: string[] = [];
  let mark = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') {
      stack.push(text.slice(mark, i).trim().replace(/\s+/g, ' '));
      mark = i + 1;
    } else if (ch === '}' || ch === ';') {
      const decl = text.slice(mark, i).trim();
      const m = /^(--[\w-]+)\s*:\s*([\s\S]*)$/.exec(decl);
      if (m && stack.length) out.push({ name: m[1], value: m[2].trim().replace(/\s+/g, ' '), where: stack.join(' ') });
      if (ch === '}') stack.pop();
      mark = i + 1;
    }
  }
  return out;
}

/**
 * The site's own values of the variables `css` reads: the tokens as this site sets them (its dark palette included),
 * and the theme stylesheet's own variables, each following what its value reads in turn. A variable neither declares
 * (one a script sets as the page runs) keeps the fallback the CSS gives it. One line per declaration: those every page
 * takes (on :root) first, as `--name: value`, then those a rule of its own sets (a language, the dark palette), in it.
 */
export function referencedTokens(state: ProjectState, css: string): string[] {
  const declared = [...declaredVars(generateTokensCss(state)), ...declaredVars(getTheme(state.site.themeId).baseCss ?? '')];
  const byName = new Map<string, { value: string; where: string }[]>();
  for (const d of declared) byName.set(d.name, [...(byName.get(d.name) ?? []), d]);
  const seen = new Set<string>();
  const queue = [...varsRead(css)];
  const root: string[] = [];
  const ruled: string[] = [];
  while (queue.length) {
    const name = queue.shift()!;
    if (seen.has(name)) continue;
    seen.add(name);
    for (const d of byName.get(name) ?? []) {
      if (d.where === ':root') root.push(`${name}: ${d.value}`);
      else ruled.push(`${d.where} { ${name}: ${d.value} }`);
      queue.push(...varsRead(d.value));
    }
  }
  return [...root, ...ruled];
}

/** The lines that fit `room` as JSON text, with how many were left out. */
function fitLines(lines: string[], room: number): { lines: string[]; leftOut?: number } {
  const kept: string[] = [];
  let used = 2;
  for (const l of lines) {
    const size = JSON.stringify(l).length + 1;
    if (used + size > room) break;
    kept.push(l);
    used += size;
  }
  return kept.length < lines.length ? { lines: kept, leftOut: lines.length - kept.length } : { lines: kept };
}

/**
 * A placement's own choices of a component, as its design reference shows them: its properties (and those it takes
 * from the component's defaults), the variant options chosen, and its style overrides by part, for the whole list and
 * per item.
 */
export function placementChoices(state: ProjectState, def: ComponentDefinition, n: InstanceNode): Record<string, unknown> {
  const inherits = inheritedProps(def, n.props);
  const out: Record<string, unknown> = {
    nodeId: n.id,
    ...(def.variantAxes ? { variants: selectedVariants(def, n.variants) } : {}),
    ...(n.overrides && Object.keys(n.overrides).length ? { styleOverrides: n.overrides } : {}),
    ...(n.itemOverrides && Object.keys(n.itemOverrides).length ? { itemStyleOverrides: n.itemOverrides } : {}),
    ...(n.appear ? { appear: n.appear } : {}),
    ...(inherits.length ? { inheritsDefault: inherits } : {}),
    props: agentProps(def, n.props, state.pages)
  };
  // Its content is the least of what it shows of the design: past the room, it goes first, then its per-item styles.
  for (const drop of ['props', 'itemStyleOverrides', 'inheritsDefault', 'appear'] as const) {
    if (JSON.stringify(out).length <= REFERENCE_ALLOWANCE.placement) break;
    if (!(drop in out)) continue;
    delete out[drop];
    out.leftOut = [...((out.leftOut as string[] | undefined) ?? []), drop];
  }
  if (JSON.stringify(out).length > REFERENCE_ALLOWANCE.placement) return { nodeId: n.id, leftOut: ['all'], note: 'Its choices are too long to show here: inspect_element reads them whole.' };
  if (out.leftOut) out.note = 'Some of its choices are too long to show here: inspect_element reads them whole.';
  return out;
}

/**
 * A theme code component's design reference. The first read holds a page of each section; `section` with `offset`
 * reads on in one of them from the `next` an earlier read returned.
 */
export function themeDesignReference(state: ProjectState, def: ComponentDefinition, opts: { section?: ReferenceSection; offset?: number; placement?: InstanceNode } = {}) {
  const { markup, css } = splitComponentSource(def.source ?? '');
  const readOnly = 'A read-only reference of how this theme section is built, for a design of your own like it: theme code cannot be changed here.';
  if (opts.section) {
    const text = opts.section === 'markup' ? markup : css;
    return { definitionId: def.id, kind: 'code', [opts.section]: textPage(text, opts.offset ?? 0, REFERENCE_ALLOWANCE[opts.section]) };
  }
  const tokens = fitLines(referencedTokens(state, css), REFERENCE_ALLOWANCE.tokens);
  const paging = 'A section whose next is a number goes on: read_component again with structure, section ("markup" or "css") and offset = that next.';
  return {
    definitionId: def.id,
    kind: 'code',
    note: `${readOnly} ${paging}`,
    markup: textPage(markup, 0, REFERENCE_ALLOWANCE.markup),
    css: textPage(css, 0, REFERENCE_ALLOWANCE.css),
    tokens: tokens.lines,
    ...(tokens.leftOut ? { tokensLeftOut: tokens.leftOut } : {}),
    ...(opts.placement ? { placement: placementChoices(state, def, opts.placement) } : {})
  };
}
