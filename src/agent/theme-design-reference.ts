import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { selectedVariants } from '@shared/variants';
import { generateTokensCss } from '@generator/index';
import { findTheme, siteTheme } from '@catalogue/index';
import { PACK_VERSION_RE, comparePackVersions } from '@catalogue/pack';
import { shippedExactly } from '@engine/shipped-copy';
import { placementProps, inheritedProps } from './context';

/**
 * A read-only design reference of a theme's code component (#3447): its markup and its CSS, each read a page at a time
 * within an allowance of its own, the site's token values that CSS uses, and a named placement's choices and style
 * overrides. It goes to every run, Developer mode or not: the themes are SiteOrigin's own, and a run asked for a
 * section "like the Features one", or to rebuild a theme section as the author's own design, needs to see how it is
 * built. A project's own code is never read here: its source stays behind Developer mode (read_source).
 */

/**
 * What one result holds of each, in characters of JSON text, so neither crowds out the other: these for a model with a
 * large window, scaled down (designReferenceScale) for a small one, whose window a few reads would otherwise fill.
 */
export const REFERENCE_ALLOWANCE = { markup: 8000, css: 7000, tokens: 2500, placement: 2000 } as const;

export type ReferenceSection = 'markup' | 'css' | 'tokens';

/** The share of REFERENCE_ALLOWANCE a model's window takes: all of it from 64k tokens, never under a third. */
export function designReferenceScale(contextWindowTokens: number): number {
  return Math.min(1, Math.max(1 / 3, contextWindowTokens / 64_000));
}

const allowance = (key: keyof typeof REFERENCE_ALLOWANCE, scale = 1) =>
  Math.floor(REFERENCE_ALLOWANCE[key] * Math.min(1, Math.max(1 / 3, scale)));

/**
 * The released source of a theme's code component that any run may read as a design reference, or null. Only the
 * theme's own release is shown, never the bytes a project holds: the release the copy is exactly from when it is on this
 * computer, else the one its theme has now, since an installed copy may be older than that, or changed by hand, and what
 * a project changed is its own code, which stays behind Developer mode (read_source).
 */
export function releasedSource(
  state: ProjectState,
  def: ComponentDefinition | undefined
): { source: string; differs: boolean; newer?: boolean } | null {
  if (!def || def.kind !== 'code' || def.owner !== 'theme') return null;
  // A copy that is exactly a first-party release's is shown as that release has it, one kept for the project beside a
  // newer release included (#5352): a section made one's own (#6330) is read from the release whose review let it.
  const exact = shippedExactly(def)?.def.source;
  if (exact !== undefined) return { source: exact, differs: false };
  // From the theme it came with: a pattern of another installed theme places its components in this site too.
  // The site's own theme's from the release the project adopted (#5351).
  const foreign = def.provenance?.pack && def.provenance.pack !== state.site.themeId ? def.provenance.pack : undefined;
  const packs = [foreign ? findTheme(foreign) : undefined, siteTheme(state)];
  const pack = packs.find((p) => p?.components.some((c) => c.id === def.id));
  const released = pack?.components.find((c) => c.id === def.id);
  if (!released || released.kind !== 'code' || released.owner !== 'theme' || typeof released.source !== 'string') return null;
  const differs = def.source !== released.source;
  // Placed from a later release than the one installed now (#5354): the release shown is the older of the two.
  const placed: unknown = state.themeLock.components[def.id]?.version;
  const newer = differs && typeof placed === 'string' && PACK_VERSION_RE.test(placed) && comparePackVersions(placed, pack!.version) > 0;
  return { source: released.source, differs, ...(newer ? { newer } : {}) };
}

/**
 * A component's Svelte source split into its markup (the template, in source order, its top-level script blocks left
 * out: the contract already says what it takes) and its CSS (the top-level style block's content). Read from a theme's
 * own release alone (releasedSource), whose blocks each start a line.
 */
export function splitComponentSource(source: string): { markup: string; css: string } {
  const css: string[] = [];
  const markup = source
    .replace(/^[ \t]*<script\b[^>]*>[\s\S]*?<\/script>[ \t]*\n?/gm, '')
    .replace(/^[ \t]*<style\b[^>]*>([\s\S]*?)<\/style>[ \t]*\n?/gm, (_m, body: string) => {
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
 * last fifth, never between the halves of a surrogate pair (an offset between them starts at the pair), and always
 * moving on. An offset past the end gives an empty last page.
 */
export function textPage(text: string, offset: number, room: number): { text: string; offset: number; total: number; next: number | null } {
  const total = text.length;
  let start = Math.min(Math.max(0, offset), total);
  if (start > 0 && start < total && /[\uDC00-\uDFFF]/.test(text[start]) && /[\uD800-\uDBFF]/.test(text[start - 1])) start--;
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
 * The custom properties a stylesheet declares, each with the rules it is declared in, outermost first (`:root`, or a
 * media query and the rule inside it), in source order, its value exactly as written. Comments are skipped, and a
 * brace or semicolon inside a quoted string or parentheses (a font's name, a data: URL) ends nothing.
 */
export function declaredVars(css: string): { name: string; value: string; where: string[] }[] {
  const out: { name: string; value: string; where: string[] }[] = [];
  const stack: string[] = [];
  let mark = 0;
  let depth = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '/' && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      const stop = close < 0 ? css.length : close + 2;
      // A comment before a declaration or a rule is not part of it.
      if (!css.slice(mark, i).trim()) mark = stop;
      i = stop - 1;
    } else if (ch === '"' || ch === "'") {
      // To its closing quote, past any escaped one.
      let j = i + 1;
      while (j < css.length && css[j] !== ch) j += css[j] === '\\' ? 2 : 1;
      i = j;
    } else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth) continue;
    else if (ch === '{') {
      stack.push(
        css
          .slice(mark, i)
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .trim()
          .replace(/\s+/g, ' ')
      );
      mark = i + 1;
    } else if (ch === '}' || ch === ';') {
      // A comment between the name and its colon is no part of either.
      const m = /^\s*(--[\w-]+)\s*(?:\/\*[\s\S]*?\*\/\s*)*:([\s\S]*)$/.exec(css.slice(mark, i));
      if (m && stack.length) out.push({ name: m[1], value: m[2].trim(), where: [...stack] });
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
 * takes (on :root) first, as `--name: value`, then those rules of their own set (a language, the dark palette), in them.
 */
export function referencedTokens(state: ProjectState, css: string): string[] {
  const declared = [...declaredVars(generateTokensCss(state)), ...declaredVars(siteTheme(state).baseCss ?? '')];
  const byName = new Map<string, { value: string; where: string[] }[]>();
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
      if (d.where.length === 1 && d.where[0] === ':root') root.push(`${name}: ${d.value}`);
      else ruled.push(`${d.where.join(' { ')} { ${name}: ${d.value} ${'}'.repeat(d.where.length).split('').join(' ')}`);
      queue.push(...varsRead(d.value));
    }
  }
  return [...root, ...ruled];
}

/** A placement's choices fitted to `room`: what is dropped first goes first, and a part's overrides one part at a time. */
function fitPlacement(out: Record<string, unknown>, room: number): Record<string, unknown> {
  const leftOut: string[] = [];
  const fits = () => JSON.stringify({ ...out, leftOut, note: PLACEMENT_CUT }).length <= room;
  // Its content is the least of what it shows of the design, then its per-item styles; then its parts' own styles, from
  // the last, so the first parts' stay whole.
  for (const drop of ['props', 'itemStyleOverrides', 'inheritsDefault', 'appear'] as const) {
    if (JSON.stringify(out).length <= room) return out;
    if (!(drop in out)) continue;
    delete out[drop];
    leftOut.push(drop);
  }
  const styles = out.styleOverrides as Record<string, unknown> | undefined;
  if (styles && !fits()) {
    const parts = Object.keys(styles);
    const kept = { ...styles };
    for (let i = parts.length - 1; i >= 0 && !fits(); i--) {
      delete kept[parts[i]];
      out.styleOverrides = kept;
      leftOut.push(`styleOverrides.${parts[i]}`);
    }
    if (!Object.keys(kept).length) delete out.styleOverrides;
  }
  return leftOut.length ? { ...out, leftOut, note: PLACEMENT_CUT } : out;
}
const PLACEMENT_CUT = 'Some of its choices are too long to show here (leftOut): inspect_element reads them whole.';

/**
 * A placement's own choices of a component, as its design reference shows them: where it is, its properties (and those
 * it takes from the component's defaults), the variant options chosen, and its style overrides by part, for the whole
 * list and per item, within `room`.
 */
export function placementChoices(
  state: ProjectState,
  def: ComponentDefinition,
  n: InstanceNode,
  owner?: OwnerRef,
  room: number = REFERENCE_ALLOWANCE.placement
): Record<string, unknown> {
  const inherits = inheritedProps(def, n.props, n.listSources);
  const out: Record<string, unknown> = {
    nodeId: n.id.slice(0, 80),
    ...(owner ? { owner } : {}),
    ...(def.variantAxes ? { variants: selectedVariants(def, n.variants) } : {}),
    ...(n.overrides && Object.keys(n.overrides).length ? { styleOverrides: n.overrides } : {}),
    ...(n.itemOverrides && Object.keys(n.itemOverrides).length ? { itemStyleOverrides: n.itemOverrides } : {}),
    ...(n.appear ? { appear: n.appear } : {}),
    ...(inherits.length ? { inheritsDefault: inherits } : {}),
    ...(n.listSources ? { listSources: n.listSources } : {}),
    props: placementProps(def, n, state.pages)
  };
  const fitted = fitPlacement(out, room);
  if (JSON.stringify(fitted).length <= room) return fitted;
  return {
    nodeId: n.id.slice(0, 80),
    ...(owner ? { owner } : {}),
    leftOut: ['all'],
    note: 'Its choices are too long to show here: inspect_element reads them whole.'
  };
}

/**
 * A theme code component's design reference, from its theme's release (releasedSource). The first read holds a page of
 * each section; `section` with `offset` reads on in one of them from the `next` an earlier read returned. `scale` is the
 * share of each allowance the model's window takes (designReferenceScale).
 */
export function themeDesignReference(
  state: ProjectState,
  def: ComponentDefinition,
  released: { source: string; differs: boolean; newer?: boolean },
  opts: { section?: ReferenceSection; offset?: number; placement?: { node: InstanceNode; owner: OwnerRef }; scale?: number } = {}
) {
  const { markup, css } = splitComponentSource(released.source);
  const sections = { markup: () => markup, css: () => css, tokens: () => referencedTokens(state, css).join('\n') };
  if (opts.section)
    return {
      definitionId: def.id,
      kind: 'code',
      [opts.section]: textPage(sections[opts.section](), opts.offset ?? 0, allowance(opts.section, opts.scale))
    };
  const readOnly =
    'A read-only reference of how this theme section is built, for a design of your own like it: theme code cannot be changed here.';
  const paging =
    'If next is a number, call read_component again with the same ID, structure: true, section ("markup", "css" or "tokens") and offset = next. Always omit placement on later reads.';
  const older = released.newer
    ? ' The copy this project has installed comes from a newer release of the theme than the one installed now: this shows the installed, older release.'
    : released.differs
      ? " The copy this project has installed differs from the theme's release (an older version): this shows the release."
      : '';
  return {
    definitionId: def.id,
    kind: 'code',
    note: `${readOnly} ${paging}${older}`,
    markup: textPage(markup, 0, allowance('markup', opts.scale)),
    css: textPage(css, 0, allowance('css', opts.scale)),
    tokens: textPage(sections.tokens(), 0, allowance('tokens', opts.scale)),
    ...(opts.placement
      ? { placement: placementChoices(state, def, opts.placement.node, opts.placement.owner, allowance('placement', opts.scale)) }
      : {})
  };
}
