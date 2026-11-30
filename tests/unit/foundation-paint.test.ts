/**
 * How the sections Foundation ships paint their text (src/engine/foundation-paint.ts, #2200) is read from the
 * committed releases' own Svelte source: each modelled element is where the model says in the markup, with its tag,
 * classes, part hook, words, list and slot, nothing unmodelled between it and the root; and every rule of the
 * stylesheet that colours, fades, sizes or moves one of them is the model's rule, under the same options and screen
 * sizes, in the same order. A release that paints a section otherwise fails here, so a refreshed release's paint is a
 * decision someone makes.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, StyleProps } from '@shared/types';
import { findTheme } from '@catalogue/index';
import { parse } from 'svelte/compiler';
import { FOUNDATION_PAINT, foundationPaint, paintStyles, type PaintNode } from '@engine/foundation-paint';

const PACKS = ['foundation', 'foundation-alt'];
type AstNode = { type: string; start: number; end: number; [key: string]: unknown };

const def = (pack: string, componentId: string): ComponentDefinition => {
  const found = findTheme(pack)?.components.find((c) => c.componentId === componentId);
  if (!found) throw new Error(`${pack} has no ${componentId}.`);
  return found;
};

/** An element of the markup as the model describes one. */
interface Seen {
  tag: string;
  tagProp?: string;
  classes: string[];
  part?: string;
  text?: { prop?: string; field?: string; rich?: boolean };
  each?: string;
  slot?: string;
  children: Seen[];
}

/** The markup's elements, with what the model reads of each; blocks (`{#if}`, `{#each}`) are passed through. */
function markup(source: string): Seen {
  const root = parse(source, { modern: true }) as unknown as { fragment: { nodes: AstNode[] } };
  const exprOf = (attr: AstNode | undefined): AstNode | undefined => {
    const v = attr?.value as AstNode | AstNode[] | true | undefined;
    const tag = Array.isArray(v) ? (v.length === 1 ? v[0] : undefined) : v === true ? undefined : v;
    return tag?.type === 'ExpressionTag' ? (tag.expression as AstNode) : undefined;
  };
  const attr = (n: AstNode, name: string) => (n.attributes as AstNode[]).find((a) => a.type === 'Attribute' && a.name === name);
  const read = (nodes: AstNode[], into: Seen, each?: string) => {
    for (const n of nodes) {
      if (n.type === 'IfBlock') {
        read(((n.consequent as AstNode).nodes as AstNode[]) ?? [], into, each);
        if (n.alternate) read(((n.alternate as AstNode).nodes as AstNode[]) ?? [], into, each);
      } else if (n.type === 'EachBlock') read((n.body as AstNode).nodes as AstNode[], into, String(((n.expression as AstNode).name as string) ?? '?'));
      else if (n.type === 'RenderTag') {
        const call = n.expression as AstNode;
        const callee = (call.callee as AstNode | undefined) ?? (((call.expression as AstNode | undefined)?.callee as AstNode) || undefined);
        const name = String((callee as AstNode | undefined)?.name ?? '');
        into.slot = name.replace(/^slot_/, '');
      } else if (n.type === 'ExpressionTag') {
        const e = n.expression as AstNode;
        if (e.type === 'Identifier') into.text = { prop: String(e.name) };
        else if (e.type === 'MemberExpression' && (e.object as AstNode).type === 'Identifier' && (e.object as AstNode).name === 'item') into.text = { field: String((e.property as AstNode).name) };
      } else if (n.type === 'RegularElement' || n.type === 'SvelteElement' || n.type === 'Component') {
        const seen: Seen = { tag: String(n.name), classes: [], children: [] };
        if (n.type === 'SvelteElement') seen.tagProp = String(((n.tag as AstNode).name as string) ?? '?');
        const cls = attr(n, 'class');
        const parts = Array.isArray(cls?.value) ? (cls.value as AstNode[]) : [];
        for (const t of parts) if (t.type === 'Text') seen.classes.push(...String(t.data).split(/\s+/).filter(Boolean));
        const e = exprOf(cls);
        for (const item of e?.type === 'ArrayExpression' ? (e.elements as AstNode[]) : []) {
          if (item.type === 'Literal' && typeof item.value === 'string') seen.classes.push(item.value);
          // `so_o?.part`, the part's override class.
          const m = item.type === 'ChainExpression' ? (item.expression as AstNode) : item;
          if (m.type === 'MemberExpression' && (m.object as AstNode).type === 'Identifier' && (m.object as AstNode).name === 'so_o') seen.part = String((m.property as AstNode).name);
        }
        if (n.type === 'Component' && n.name === 'SoRichText') {
          const v = exprOf(attr(n, 'value'));
          if (v?.type === 'Identifier') seen.text = { prop: String(v.name), rich: true };
          seen.tag = 'div';
        }
        // The elements an `{#each}` repeats are those directly in it.
        if (each) seen.each = each;
        read((n.fragment as AstNode).nodes as AstNode[], seen);
        into.children.push(seen);
      }
    }
  };
  const top: Seen = { tag: '', classes: [], children: [] };
  read(root.fragment.nodes, top);
  expect(top.children).toHaveLength(1);
  return top.children[0];
}

/** Where `model` differs from the markup element `seen`, and so on down. */
function markupProblems(model: PaintNode, seen: Seen, path: string): string[] {
  const out: string[] = [];
  const at = `${path} > ${model.classes[0]}`;
  if (model.text?.tagProp) {
    if (seen.tagProp !== model.text.tagProp) out.push(`${at}: its tag is ${seen.tagProp ?? seen.tag}, not the property ${model.text.tagProp}.`);
  } else if (seen.tag !== model.tag) out.push(`${at}: it is a <${seen.tag}>, not a <${model.tag}>.`);
  if (seen.classes.join(' ') !== model.classes.join(' ')) out.push(`${at}: its classes are "${seen.classes.join(' ')}".`);
  if (seen.part !== model.part) out.push(`${at}: its part hook is ${seen.part ?? 'none'}.`);
  if (seen.each !== model.each) out.push(`${at}: it repeats over ${seen.each ?? 'nothing'}.`);
  if (seen.slot !== model.slot) out.push(`${at}: it renders the slot ${seen.slot ?? 'none'}.`);
  const words = model.text ? { ...(model.text.prop ? { prop: model.text.prop } : {}), ...(model.text.field ? { field: model.text.field } : {}), ...(model.text.rich ? { rich: true } : {}) } : undefined;
  if (JSON.stringify(seen.text) !== JSON.stringify(words)) out.push(`${at}: it shows ${JSON.stringify(seen.text)}.`);
  // A slot's element renders only the slot, and a text's only its words.
  if ((model.slot || model.text) && seen.children.length) out.push(`${at}: it holds other elements too.`);
  for (const child of model.children ?? []) {
    const match = seen.children.find((c) => c.classes[0] === child.classes[0]);
    if (!match) out.push(`${at}: no child element is .${child.classes[0]}.`);
    else out.push(...markupProblems(child, match, at));
  }
  return out;
}

/** The screen sizes a media query applies at, as the model keys them; null for print, which no visitor's screen is. */
function sizeOf(query: string): string | null | undefined {
  const q = query.replace(/\s+/g, ' ').trim();
  if (/^print\b/.test(q)) return null;
  if (q === '(min-width: 768px)') return '@tablet';
  if (q === '(min-width: 1024px)') return '@desktop';
  if (q === '(max-width: 767.98px)') return '@phone';
  return undefined;
}

/** A declaration as the model's style properties write it; nothing for one that paints no text and nothing behind it. */
function propsOf(prop: string, raw: string): StyleProps {
  const value = raw.replace(/\s+/g, ' ').trim();
  const color = /^var\(--so-(color-[\w-]+)\)$/.exec(value);
  const read = color ? { token: color[1].replace('color-', 'color.') } : value;
  if (prop === 'color' || prop === 'background' || prop === 'background-color') return { [prop === 'color' ? 'color' : 'background']: read } as StyleProps;
  if (prop === 'opacity') return { opacity: Number(value) };
  if (prop === 'font-size') {
    const size = /^var\(--so-text-([\w-]+)-size\)$/.exec(value);
    return { textStyle: size ? `text.${size[1]}` : value };
  }
  if (prop === 'position') return { position: value };
  if (/^(inset|top|bottom|left|right)(-[a-z-]+)?$/.test(prop)) return { inset: value };
  if (/^(background-image|transform|translate|rotate|scale|filter|backdrop-filter|mix-blend-mode|visibility|-webkit-text-fill-color|content-visibility)$/.test(prop)) return { [prop]: value } as StyleProps;
  if (prop === 'box-shadow' && /\binset\b/.test(value)) return { shadow: value };
  if (prop === 'display' && value === 'none') return { hidden: true };
  return {};
}

/** Declarations the model leaves out on purpose, by component, class and property. */
const LEFT_OUT: Record<string, string[]> = {
  // A hairline ring at the panel's edge, not under its words.
  'cta.banner': ['cta__panel box-shadow']
};

/**
 * The rules of a section's stylesheet that paint the modelled elements, keyed as the model keys them (by the options
 * a selector's `:where()` names and the screen size), each element's in the stylesheet's order.
 */
function stylesheetRules(source: string, model: PaintNode, componentId: string, axes: string[]): { rules: Record<string, Record<string, StyleProps>>; problems: string[] } {
  const ast = parse(source, { modern: true }) as unknown as { css: { children: AstNode[] } };
  const own = new Map<string, string[]>();
  const walk = (n: PaintNode, above: string[]) => {
    own.set(n.classes[0], above);
    n.children?.forEach((c) => walk(c, [...above, ...n.classes]));
  };
  walk(model, []);
  const block = model.classes[0];
  const rules: Record<string, Record<string, StyleProps>> = {};
  const problems: string[] = [];
  const rule = (r: AstNode, size: string | undefined) => {
    const prelude = source.slice((r.prelude as AstNode).start, (r.prelude as AstNode).end);
    const decls = ((r.block as AstNode).children as AstNode[]).filter((d) => d.type === 'Declaration');
    for (const selector of prelude.split(/,(?![^(]*\))/).map((x) => x.trim())) {
      if (/:empty\b/.test(selector)) continue; // An empty element shows no text.
      const plain = selector.replace(/:global\(([^()]*)\)/g, '$1');
      // The subject: the compound after the last combinator outside brackets.
      let depth = 0;
      let cut = 0;
      for (let i = 0; i < plain.length; i++) {
        const c = plain[i];
        if (c === '(') depth++;
        else if (c === ')') depth--;
        else if (depth === 0 && /[\s>+~]/.test(c)) cut = i + 1;
      }
      const subject = plain.slice(cut);
      const subjectClass = /^\.([\w-]+)/.exec(subject)?.[1];
      if (!subjectClass || !own.has(subjectClass)) continue;
      const conditions: string[] = [];
      for (const m of plain.matchAll(/\.([\w-]+)/g)) {
        const cls = m[1];
        if (cls === subjectClass) continue;
        const option = cls.startsWith(`${block}--`) ? cls.slice(block.length + 2) : undefined;
        const axis = option && axes.find((a) => option.startsWith(`${a}-`));
        if (axis) conditions.push(option!);
        else if (!own.get(subjectClass)!.includes(cls)) problems.push(`${selector}: .${cls} is neither an option nor an element around .${subjectClass}.`);
      }
      // Every condition is in a :where(), so the rule is as strong as the element's own class.
      if ((plain.replace(/:where\([^()]*\)/g, '').match(/\.[\w-]/g) ?? []).length !== 1) problems.push(`${selector}: stronger than the element's own class.`);
      const key = `${conditions.length ? conditions.sort().join('+') : 'base'}${size ?? ''}`;
      for (const d of decls) {
        const prop = String(d.property).toLowerCase();
        if (prop.startsWith('--') || LEFT_OUT[componentId]?.includes(`${subjectClass} ${prop}`)) continue;
        const props = propsOf(prop, String(d.value));
        if (!Object.keys(props).length) continue;
        const into = (rules[subjectClass] ??= {});
        into[key] = { ...into[key], ...props };
      }
    }
  };
  for (const n of ast.css.children) {
    if (n.type === 'Rule') rule(n, undefined);
    else if (n.type === 'Atrule' && n.name === 'media') {
      const size = sizeOf(String(n.prelude));
      if (size === null) continue;
      if (size === undefined) {
        problems.push(`@media ${String(n.prelude)} is not a screen size the model reads.`);
        continue;
      }
      for (const r of ((n.block as AstNode).children as AstNode[]) ?? []) if (r.type === 'Rule') rule(r, size);
    } else if (n.type === 'Atrule' && n.name !== 'keyframes') problems.push(`@${String(n.name)} is not read.`);
  }
  return { rules, problems };
}

describe('how Foundation’s sections paint their text, held to each release’s source (#2200)', () => {
  const cases = PACKS.flatMap((pack) => Object.keys(FOUNDATION_PAINT).map((componentId) => ({ pack, componentId })));

  it.each(cases)('$pack’s $componentId renders the elements the model reads', ({ pack, componentId }) => {
    const d = def(pack, componentId);
    expect(foundationPaint(d)).toBe(FOUNDATION_PAINT[componentId]);
    expect(markupProblems(FOUNDATION_PAINT[componentId], markup(d.source!), componentId)).toEqual([]);
    // Every part the model hooks is a part of the definition, on that element.
    const parts = (n: PaintNode): string[] => [...(n.part ? [n.part] : []), ...(n.children ?? []).flatMap(parts)];
    for (const pid of parts(FOUNDATION_PAINT[componentId])) expect(d.parts[pid]?.nodeId, `${componentId}.${pid}`).toBe(pid);
  });

  it.each(cases)('$pack’s $componentId paints them with the model’s rules', ({ pack, componentId }) => {
    const d = def(pack, componentId);
    const model = FOUNDATION_PAINT[componentId];
    const axes = Object.keys(d.variantAxes ?? {});
    const { rules, problems } = stylesheetRules(d.source!, model, componentId, axes);
    expect(problems).toEqual([]);
    const modelled: Record<string, Record<string, StyleProps>> = {};
    const walk = (n: PaintNode) => {
      if (n.rules && Object.keys(n.rules).length) modelled[n.classes[0]] = Object.fromEntries(Object.entries(n.rules).map(([k, v]) => [k.split('@')[0].split('+').sort().join('+') + (k.includes('@') ? `@${k.split('@')[1]}` : ''), v]));
      n.children?.forEach(walk);
    };
    walk(model);
    // In the stylesheet's order, which decides which of two rules that both apply wins.
    const ordered = (r: Record<string, Record<string, StyleProps>>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Object.entries(v)]));
    expect(ordered(modelled)).toEqual(ordered(rules));
    // Each option a rule names is one the section offers.
    for (const r of Object.values(modelled))
      for (const key of Object.keys(r))
        for (const c of key.split('@')[0].split('+')) if (c !== 'base') expect(axes.some((a) => c.startsWith(`${a}-`) && Object.hasOwn(d.variantAxes![a].options, c.slice(a.length + 1))), `${componentId} ${c}`).toBe(true);
  });

  it('describes nothing for a section changed from what Foundation ships', () => {
    const d = def('foundation', 'hero.split');
    expect(foundationPaint({ ...d, source: `${d.source}\n` })).toBeUndefined();
    expect(foundationPaint({ ...d, kind: 'code', owner: 'project' } as ComponentDefinition)).toBeUndefined();
  });

  it('applies a section’s rules for the options chosen, a later rule winning where both apply', () => {
    const hero = FOUNDATION_PAINT['hero.split'];
    const tone = (t: string) => (axis: string) => (axis === 'tone' ? t : 'default');
    expect(paintStyles(hero.rules, tone('default'))).toEqual({ base: { background: { token: 'color.background' }, color: { token: 'color.text' } } });
    expect(paintStyles(hero.rules, tone('inverse'))).toEqual({ base: { background: { token: 'color.inverse' }, color: { token: 'color.on-inverse' } } });
    expect(paintStyles({ 'layout-wide+tone-dark@tablet': { opacity: 0.5 } }, (a) => ({ layout: 'wide', tone: 'dark' })[a] ?? '')).toEqual({ tablet: { opacity: 0.5 }, desktop: { opacity: 0.5 } });
    expect(paintStyles({ 'layout-wide+tone-dark@tablet': { opacity: 0.5 } }, (a) => ({ layout: 'wide' })[a] ?? '')).toEqual({});
    expect(paintStyles({ 'base@wide': { opacity: 0.5 } }, () => '')).toBeNull();
  });
});
