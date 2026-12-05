/**
 * How the sections Foundation ships paint their text (src/engine/foundation-paint.ts, #2200) is read from the
 * committed releases' own Svelte source: each modelled element is where the model says in the markup, with its tag,
 * classes, part hooks, words, list and slot, nothing unmodelled between it and the root, and every element that shows
 * words or a slot modelled; and every rule of the stylesheet that colours, fades, sizes, hides or moves one of them is
 * the model's rule, under the same options and screen sizes, in the same order. Strict on purpose: markup or a
 * selector it does not know is a problem, so a refreshed release's paint is a decision someone makes.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, StyleProps } from '@shared/types';
import { findTheme } from '@catalogue/index';
import { parse } from 'svelte/compiler';
import { FOUNDATION_PAINT, foundationPaint, paintStyles, type PaintNode } from '@engine/foundation-paint';
import { unmarkedSource } from '@engine/shipped-copy';
import { itemHeadingNames } from '@shared/item-heading';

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
  /** The part whose item class it carries (`so_oi?.[item.id]?.part`). */
  itemPart?: string;
  text?: { prop?: string; field?: string; rich?: boolean };
  each?: string;
  slot?: string;
  /** A runtime component (a button, an icon, a picture): it draws in its own colours. */
  component?: boolean;
  children: Seen[];
}

const member = (e: AstNode | undefined): AstNode | undefined => (e?.type === 'ChainExpression' ? (e.expression as AstNode) : e);
const isId = (e: unknown, name: string) => (e as AstNode | undefined)?.type === 'Identifier' && (e as AstNode).name === name;

/** The markup's elements, with what the model reads of each; `{#if}` and `{#each}` are passed through. */
function markup(source: string): { root: Seen; problems: string[] } {
  const ast = parse(source, { modern: true }) as unknown as { fragment: { nodes: AstNode[] } };
  const problems: string[] = [];
  const exprOf = (attr: AstNode | undefined): AstNode | undefined => {
    const v = attr?.value as AstNode | AstNode[] | true | undefined;
    const tag = Array.isArray(v) ? (v.length === 1 ? v[0] : undefined) : v === true ? undefined : v;
    return tag?.type === 'ExpressionTag' ? (tag.expression as AstNode) : undefined;
  };
  const attr = (n: AstNode, name: string) => (n.attributes as AstNode[]).find((a) => a.type === 'Attribute' && a.name === name);
  /** The section's own snippets of one parameter, declared beside its root: read where they are rendered. */
  const snippets = new Map<string, AstNode>();
  for (const n of ast.fragment.nodes) {
    const params = n.parameters as AstNode[] | undefined;
    if (n.type === 'SnippetBlock' && (n.expression as AstNode).type === 'Identifier' && params?.length === 1 && params[0].type === 'Identifier') snippets.set(String((n.expression as AstNode).name), n);
  }
  /**
   * Whether a snippet only lays out the words it is given: it shows its parameter, or the pieces a list of its own
   * repeats, as words, through `{#if}`s and `{#each}`es and elements that carry nothing but a direction, which paint
   * nothing of their own. tests/unit/shipped-copy.test.ts reads that the pieces are the same words.
   */
  const laysOut = (snippet: AstNode): boolean => {
    const shown = new Set([String((snippet.parameters as AstNode[])[0].name)]);
    const plain = (nodes: AstNode[]): boolean =>
      nodes.every((n) => {
        if (n.type === 'Text') return true;
        if (n.type === 'ExpressionTag') return (n.expression as AstNode).type === 'Identifier' && shown.has(String((n.expression as AstNode).name));
        if (n.type === 'IfBlock') return plain(((n.consequent as AstNode).nodes as AstNode[]) ?? []) && (!n.alternate || plain(((n.alternate as AstNode).nodes as AstNode[]) ?? []));
        if (n.type === 'EachBlock' && (n.context as AstNode | null)?.type === 'Identifier' && !n.fallback) {
          shown.add(String((n.context as AstNode).name));
          return plain((n.body as AstNode).nodes as AstNode[]);
        }
        const attrs = (n.attributes as AstNode[] | undefined) ?? [];
        return (n.type === 'RegularElement' && (n.name === 'bdo' || n.name === 'bdi') && attrs.every((a) => a.type === 'Attribute' && a.name === 'dir') && plain((n.fragment as AstNode).nodes as AstNode[])) || (n.type === 'RegularElement' && n.name === 'wbr' && !attrs.length);
      });
    return plain((snippet.body as AstNode).nodes as AstNode[]);
  };
  /** The words an element shows: a property, an item's field, or something else. */
  const words = (e: AstNode | undefined, into: Seen) => {
    const read =
      e?.type === 'Identifier' ? { prop: String(e.name) } : e?.type === 'MemberExpression' && isId(e.object, 'item') && !e.computed ? { field: String((e.property as AstNode).name) } : { other: true };
    if (into.text !== undefined && !into.component) problems.push(`.${into.classes[0]} shows more than one value.`);
    into.text = read as Seen['text'];
  };
  const read = (nodes: AstNode[], into: Seen, depth: number, each?: string) => {
    for (const n of nodes) {
      if (n.type === 'IfBlock') {
        read(((n.consequent as AstNode).nodes as AstNode[]) ?? [], into, depth, each);
        if (n.alternate) read(((n.alternate as AstNode).nodes as AstNode[]) ?? [], into, depth, each);
      } else if (n.type === 'EachBlock') {
        // Each item as `item`, keyed by its ID: what the model's fields and item hooks read.
        if (!isId(n.context, 'item') || !(n.expression as AstNode).name) problems.push(`{#each} at ${n.start} does not give each item of a property as \`item\`.`);
        read((n.body as AstNode).nodes as AstNode[], into, depth, String((n.expression as AstNode).name ?? '?'));
      } else if (n.type === 'RenderTag') {
        const call = member(n.expression as AstNode)!;
        const name = String((member(call.callee as AstNode) as AstNode | undefined)?.name ?? '');
        const snippet = (call.callee as AstNode).type === 'Identifier' ? snippets.get(name) : undefined;
        if (snippet) {
          // A snippet of the section's own given words to lay out shows them as its element's words.
          if (!laysOut(snippet) || (call.arguments as AstNode[]).length !== 1) problems.push(`{@render ${name}()} at ${n.start} shows more than the words it is given.`);
          words(((call.arguments as AstNode[]) ?? [])[0], into);
          continue;
        }
        if (into.slot !== undefined) problems.push(`.${into.classes[0]} renders more than one slot.`);
        into.slot = name.replace(/^slot_/, '');
      } else if (n.type === 'ExpressionTag') {
        words(n.expression as AstNode, into);
      } else if (n.type === 'SnippetBlock' && depth === 0 && nodes === ast.fragment.nodes && snippets.get(String((n.expression as AstNode).name)) === n) {
        // Read where it is rendered.
      } else if (n.type === 'ConstTag' || n.type === 'SnippetBlock' || n.type === 'HtmlTag' || n.type === 'KeyBlock' || n.type === 'AwaitBlock') {
        problems.push(`${n.type} at ${n.start} is not read.`);
      } else if (n.type === 'RegularElement' || n.type === 'SvelteElement' || n.type === 'Component') {
        const seen: Seen = { tag: String(n.name), classes: [], children: [] };
        if (n.type === 'SvelteElement') seen.tagProp = String(((n.tag as AstNode).name as string) ?? '?');
        if ((n.attributes as AstNode[]).some((a) => a.type === 'ClassDirective' || a.type === 'StyleDirective' || (a.type === 'Attribute' && a.name === 'style'))) problems.push(`<${seen.tag}> at ${n.start} has a class or style directive.`);
        const cls = attr(n, 'class');
        const parts = Array.isArray(cls?.value) ? (cls.value as AstNode[]) : [];
        for (const t of parts) if (t.type === 'Text') seen.classes.push(...String(t.data).split(/\s+/).filter(Boolean));
        const e = exprOf(cls);
        if (e && e.type !== 'ArrayExpression') problems.push(`<${seen.tag}> at ${n.start} has a class that is not a list.`);
        for (const item of e?.type === 'ArrayExpression' ? (e.elements as AstNode[]) : []) {
          const m = member(item)!;
          if (item.type === 'Literal' && typeof item.value === 'string') seen.classes.push(item.value);
          // `so_o?.part`, the part's override class.
          else if (m.type === 'MemberExpression' && isId(m.object, 'so_o')) seen.part = String((m.property as AstNode).name);
          // `so_oi?.[item.id]?.part`, the part's item class.
          else if (m.type === 'MemberExpression' && member(m.object as AstNode)?.type === 'MemberExpression' && isId((member(m.object as AstNode) as AstNode).object, 'so_oi')) seen.itemPart = String((m.property as AstNode).name);
          // `so_px?.part && 'so-px'`, the parallax frame a placement turns on (#3504): it frames the picture and paints no text.
          else if (item.type === 'LogicalExpression' && member(item.left as AstNode)?.type === 'MemberExpression' && isId((member(item.left as AstNode) as AstNode).object, 'so_px') && (item.right as AstNode).value === 'so-px') continue;
          // The root's options (`hero--tone-${variant_tone}`) and what the page gives it; nothing else.
          else if (!(depth === 0 && (item.type === 'TemplateLiteral' || isId(item, 'className') || (m.type === 'MemberExpression' && isId(m.object, 'so_o'))))) problems.push(`<${seen.tag}> at ${n.start} has a class this does not read.`);
        }
        if (n.type === 'Component') {
          if (n.name === 'SoRichText') {
            const v = exprOf(attr(n, 'value'));
            seen.text = v?.type === 'Identifier' ? { prop: String(v.name), rich: true } : undefined;
            seen.tag = 'div';
          } else seen.component = true;
        }
        // The elements an `{#each}` repeats are those directly in it.
        if (each) seen.each = each;
        read((n.fragment as AstNode).nodes as AstNode[], seen, depth + 1);
        into.children.push(seen);
      }
    }
  };
  const top: Seen = { tag: '', classes: [], children: [] };
  read(ast.fragment.nodes, top, 0);
  expect(top.children).toHaveLength(1);
  return { root: top.children[0], problems };
}

/** Whether an element shows words or a slot of its own or inside it, outside a runtime component. */
const holds = (x: Seen): boolean => !x.component && (!!x.text || !!x.slot || x.children.some(holds));

/** Where `model` differs from the markup element `seen`, and so on down. */
function markupProblems(d: ComponentDefinition, model: PaintNode, seen: Seen, path: string): string[] {
  const out: string[] = [];
  const at = `${path} > ${model.classes[0]}`;
  if (model.text?.tagProp) {
    if (seen.tagProp !== model.text.tagProp) out.push(`${at}: its tag is ${seen.tagProp ?? seen.tag}, not the property ${model.text.tagProp}.`);
  } else if (model.text?.itemHeading) {
    // The item's heading the script derives from headingLevel, exactly as shared/item-heading.ts reads it.
    if (!seen.tagProp || !itemHeadingNames(parse(d.source ?? '', { modern: true }) as never, d.source ?? '').has(seen.tagProp)) out.push(`${at}: its tag is ${seen.tagProp ?? seen.tag}, not an item's heading.`);
  } else if (seen.tag !== model.tag || seen.tagProp) out.push(`${at}: it is a <${seen.tagProp ?? seen.tag}>, not a <${model.tag}>.`);
  if (seen.classes.join(' ') !== model.classes.join(' ')) out.push(`${at}: its classes are "${seen.classes.join(' ')}".`);
  if (seen.part !== model.part) out.push(`${at}: its part hook is ${seen.part ?? 'none'}.`);
  // A part of a list's items takes each item's own class too, which its item styles reach it by.
  const listed = model.part && d.parts[model.part]?.list ? model.part : undefined;
  if (seen.itemPart !== listed) out.push(`${at}: its item hook is ${seen.itemPart ?? 'none'}.`);
  if (seen.each !== model.each) out.push(`${at}: it repeats over ${seen.each ?? 'nothing'}.`);
  if (seen.slot !== model.slot) out.push(`${at}: it renders the slot ${seen.slot ?? 'none'}.`);
  const words = model.text ? { ...(model.text.prop ? { prop: model.text.prop } : {}), ...(model.text.field ? { field: model.text.field } : {}), ...(model.text.rich ? { rich: true } : {}) } : undefined;
  if (JSON.stringify(seen.text) !== JSON.stringify(words)) out.push(`${at}: it shows ${JSON.stringify(seen.text)}.`);
  // A slot's element renders only the slot, and a text's only its words.
  if ((model.slot || model.text) && seen.children.length) out.push(`${at}: it holds other elements too.`);
  for (const child of model.children ?? []) {
    const matches = seen.children.filter((c) => c.classes[0] === child.classes[0]);
    if (matches.length !== 1) out.push(`${at}: ${matches.length} child elements are .${child.classes[0]}.`);
    else out.push(...markupProblems(d, child, matches[0], at));
  }
  // Every element that shows words or a slot is read.
  for (const c of seen.children) if (holds(c) && !(model.children ?? []).some((m) => m.classes[0] === c.classes[0])) out.push(`${at}: .${c.classes[0] ?? c.tag} shows words or a slot the model leaves out.`);
  return out;
}

/** The screen sizes a media query applies at, as the model keys them; null for print, which no visitor's screen is. */
function sizeOf(query: string): string | null | undefined {
  const q = query.replace(/\s+/g, ' ').trim();
  if (!q.includes(',') && /^print( and .*)?$/.test(q)) return null;
  if (q === '(min-width: 768px)') return '@tablet';
  if (q === '(min-width: 1024px)') return '@desktop';
  if (q === '(max-width: 767.98px)') return '@phone';
  return undefined;
}

/** A list split at its own commas, not those inside brackets. */
function splitTop(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      out.push(list.slice(from, i));
      from = i + 1;
    }
  }
  out.push(list.slice(from));
  return out.map((x) => x.trim()).filter(Boolean);
}

/** A rule's declarations as the model's style properties write them; nothing for those that paint no text and nothing behind it. */
function propsOf(decls: Array<{ prop: string; value: string }>): StyleProps {
  const out: Record<string, unknown> = {};
  const size = decls.map((d) => (d.prop === 'font-size' ? /^var\(--so-text-([\w-]+)-size\)$/.exec(d.value)?.[1] : undefined)).find(Boolean);
  for (const { prop, value } of decls) {
    const color = /^var\(--so-(color-[\w-]+)\)$/.exec(value);
    const read = color ? { token: color[1].replace('color-', 'color.') } : value;
    if (prop === 'color') out.color = read;
    else if (prop === 'background' || prop === 'background-color') out.background = read;
    else if (prop === 'opacity') out.opacity = Number(value);
    else if (prop === 'font-size') out.textStyle = size ? `text.${size}` : value;
    // The weight of the text style its size is: the model's text style says both.
    else if (prop === 'font-weight' && !(size && value === `var(--so-text-${size}-weight)`)) out.fontWeight = value;
    else if (prop === 'position') out.position = value;
    else if (/^(inset|top|bottom|left|right)(-[a-z-]+)?$/.test(prop)) out.inset = value;
    else if (/^(background-image|background-clip|transform|translate|rotate|scale|filter|backdrop-filter|mix-blend-mode|visibility|-webkit-text-fill-color|content-visibility|zoom)$/.test(prop)) out[prop] = value;
    else if (prop === 'box-shadow' && /\binset\b/.test(value)) out.shadow = value;
    else if (prop === 'display' && (value === 'none' || value === 'contents')) out.display = value;
  }
  return out as StyleProps;
}

/** Declarations the model leaves out on purpose, by component, class and property, with their exact value. */
const LEFT_OUT: Record<string, Record<string, string>> = {
  // A hairline ring at the panel's edge, inside its padding, not under its words.
  'cta.banner': { 'cta__panel box-shadow': 'inset 0 0 0 1px color-mix(in srgb, currentColor 10%, transparent), inset 0 1px 0 color-mix(in srgb, currentColor 8%, transparent)' }
};

/**
 * The rules of a section's stylesheet that paint the modelled elements, keyed as the model keys them (by the options
 * a selector's `:where()` names and the screen size), each element's in the stylesheet's order.
 */
function stylesheetRules(source: string, model: PaintNode, componentId: string, axes: string[]): { rules: Record<string, Record<string, StyleProps>>; problems: string[] } {
  const ast = parse(source, { modern: true }) as unknown as { css: { children: AstNode[] } };
  /** Each modelled element's own class: the classes around it, and its parent's. */
  const around = new Map<string, { above: string[]; parent: string[] }>();
  const walk = (n: PaintNode, above: string[], parent: string[]) => {
    around.set(n.classes[0], { above, parent });
    n.children?.forEach((c) => walk(c, [...above, ...n.classes], n.classes));
  };
  walk(model, [], []);
  const block = model.classes[0];
  const isOption = (cls: string) => cls.startsWith(`${block}--`) && axes.some((a) => cls.slice(block.length + 2).startsWith(`${a}-`));
  const rules: Record<string, Record<string, StyleProps>> = {};
  const last = new Map<string, string>();
  const problems: string[] = [];
  const rule = (r: AstNode, size: string | undefined) => {
    const prelude = source.slice((r.prelude as AstNode).start, (r.prelude as AstNode).end);
    const children = (r.block as AstNode).children as AstNode[];
    if (children.some((c) => c.type !== 'Declaration')) problems.push(`${prelude}: a rule nested in it is not read.`);
    const decls = children.filter((d) => d.type === 'Declaration').map((d) => ({ prop: String(d.property).toLowerCase(), value: String(d.value).replace(/\s+/g, ' ').trim() }));
    for (const selector of splitTop(prelude)) {
      const plain = selector.replace(/:global\(([^()]*)\)/g, '$1');
      const named = [...plain.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
      if (!named.some((c) => around.has(c))) continue;
      // The subject: the compound after the last combinator outside brackets.
      let depth = 0;
      let cut = 0;
      for (let i = 0; i < plain.length; i++) {
        const c = plain[i];
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        else if (depth === 0 && /[\s>+~]/.test(c)) cut = i + 1;
      }
      const subject = plain.slice(cut);
      const ancestry = plain.slice(0, cut).trim();
      if (/^\.[\w-]+:where\(:empty\)$/.test(subject)) continue; // An empty element shows no text.
      // A class, then only conditions that add no strength.
      const own = /^\.([\w-]+)((?::where\([^()]*(?:\([^()]*\))?[^()]*\))*)$/.exec(subject);
      if (!own) {
        problems.push(`${selector}: its subject "${subject}" is not a class with :where() conditions.`);
        continue;
      }
      const subjectClass = own[1];
      // A rule on an element the model does not read, under one it does (a button in a modelled panel): not its paint.
      if (!around.has(subjectClass)) continue;
      if (/[+~]/.test(ancestry.replace(/\([^()]*\)/g, ''))) problems.push(`${selector}: a sibling combinator is not read.`);
      const conditions: string[] = [];
      for (const cls of named) {
        if (cls === subjectClass) continue;
        if (isOption(cls)) conditions.push(cls.slice(block.length + 2));
        else if (!around.get(subjectClass)!.above.includes(cls)) problems.push(`${selector}: .${cls} is neither an option nor an element around .${subjectClass}.`);
      }
      // Right after a child combinator: the subject's own parent, or an option of the root when that is its parent.
      if (ancestry.endsWith('>')) {
        const left = ancestry.slice(0, -1).trim();
        const inner = /:where\(([^()]*)\)$/.exec(left)?.[1] ?? left;
        const lastCompound = inner.split(/[\s>]+/).at(-1) ?? '';
        const parent = around.get(subjectClass)!.parent;
        const ok = parent.some((c) => lastCompound.includes(`.${c}`)) || (parent[0] === block && [...lastCompound.matchAll(/\.([\w-]+)/g)].every((m) => isOption(m[1])));
        if (!ok) problems.push(`${selector}: what it names before ">" is not .${subjectClass}'s parent.`);
      }
      // Every condition is in a :where(), so the rule is as strong as the element's own class.
      if ((plain.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '').match(/[.#[]|:(?!where)/g) ?? []).length !== 1) problems.push(`${selector}: stronger than the element's own class.`);
      const key = `${conditions.length ? conditions.sort().join('+') : 'base'}${size ?? ''}`;
      const kept = decls.filter((d) => {
        if (/^--so-(color|text|font)/.test(d.prop)) problems.push(`${selector}: it sets the site style ${d.prop}.`);
        if (d.prop.startsWith('--')) return false;
        const left = LEFT_OUT[componentId]?.[`${subjectClass} ${d.prop}`];
        return left === undefined || left !== d.value;
      });
      const props = propsOf(kept);
      if (!Object.keys(props).length) continue;
      const into = (rules[subjectClass] ??= {});
      // A rule under conditions seen before, after another: the stylesheet's order is not the model's.
      if (Object.hasOwn(into, key) && last.get(subjectClass) !== key) problems.push(`${selector}: it comes after another rule with the same conditions as an earlier one.`);
      into[key] = { ...into[key], ...props };
      last.set(subjectClass, key);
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
      for (const r of ((n.block as AstNode).children as AstNode[]) ?? []) {
        if (r.type === 'Rule') rule(r, size);
        else problems.push(`@media ${String(n.prelude)} holds an at-rule.`);
      }
    } else if (n.type === 'Atrule' && n.name !== 'keyframes') problems.push(`@${String(n.name)} is not read.`);
  }
  return { rules, problems };
}

describe('how Foundation’s sections paint their text, held to each release’s source (#2200)', () => {
  it('models the six sections the issue names', () => {
    expect(Object.keys(FOUNDATION_PAINT).sort()).toEqual(['content.text', 'cta.banner', 'features.grid', 'hero.split', 'layout.section', 'layout.split']);
  });

  const cases = PACKS.flatMap((pack) => Object.keys(FOUNDATION_PAINT).map((componentId) => ({ pack, componentId })));

  it.each(cases)('$pack’s $componentId renders the elements the model reads', ({ pack, componentId }) => {
    const d = def(pack, componentId);
    expect(foundationPaint(d)).toBe(FOUNDATION_PAINT[componentId]);
    // As a publication carries it too, its editor markers taken out.
    expect(foundationPaint({ ...d, source: unmarkedSource(d.source!) })).toBe(FOUNDATION_PAINT[componentId]);
    const { root, problems } = markup(d.source!);
    expect(problems).toEqual([]);
    expect(markupProblems(d, FOUNDATION_PAINT[componentId], root, componentId)).toEqual([]);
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

  it('finds a release that paints otherwise than the model', () => {
    const d = def('foundation', 'hero.split');
    const model = FOUNDATION_PAINT['hero.split'];
    const problemsOf = (source: string) => {
      const { root, problems } = markup(source);
      const css = stylesheetRules(source, model, 'hero.split', Object.keys(d.variantAxes ?? {}));
      return [...problems, ...markupProblems(d, model, root, 'hero.split'), ...css.problems, ...(JSON.stringify(css.rules) === JSON.stringify(stylesheetRules(d.source!, model, 'hero.split', Object.keys(d.variantAxes ?? {})).rules) ? [] : ['rules differ'])];
    };
    const edit = (from: string, to: string) => {
      expect(d.source!.includes(from), from).toBe(true);
      return problemsOf(d.source!.replace(from, to));
    };
    expect(problemsOf(d.source!)).toEqual([]);
    const style = '</style>';
    for (const [from, to] of [
      // A later rule repainting the band under no condition, after the tone rules.
      [style, '.hero { color: var(--so-color-text); }\n</style>'],
      // A nested rule, a query that is also a screen's, a rule by tag, a selector list inside :is().
      [style, '.hero__heading { @media (min-width: 768px) { color: #fff; } }\n</style>'],
      [style, '@media print, screen and (min-width: 768px) { .hero__heading { color: #fff; } }\n</style>'],
      [style, 'p.hero__lead { color: #fff; }\n</style>'],
      [style, ':is(.hero__heading, :where(.hero__lead)) { color: #fff; }\n</style>'],
      [style, '.hero__heading:not(:empty) { color: #fff; }\n</style>'],
      [style, ':global(.hero__content h1) { color: #fff; }\n</style>'],
      [style, ':where(.hero--tone-inverse) > .hero__lead { color: #fff; }\n</style>'],
      [style, '.hero[class] { color: #fff; }\n</style>'],
      [style, '.hero { --so-color-muted: #fff; }\n</style>'],
      [style, '.hero__content { display: contents; }\n</style>'],
      // Markup: a second value, a wrapper around the heading, a class directive, an item named otherwise.
      ['{heading}</svelte:element>', '{heading}{lead}</svelte:element>'],
      ["<div class=\"hero__content\">", "<div class=\"hero__content\"><div class=\"hero__wrap\"><p class=\"hero__extra\">{heading}</p></div>"],
      ["class={['hero__lead', so_o?.lead]}", "class={['hero__lead', so_o?.lead]} class:washed={true}"]
    ])
      expect(edit(from, to), to).not.toEqual([]);
  });

  it('reads a snippet of the section’s own where it is rendered, only while it lays out the words it is given (#3184)', () => {
    const d = def('foundation', 'features.grid');
    const problemsOf = (source: string) => {
      const { root, problems } = markup(source);
      return [...problems, ...markupProblems(d, FOUNDATION_PAINT['features.grid'], root, 'features.grid')];
    };
    expect(problemsOf(d.source!)).toEqual([]);
    for (const [from, to] of [
      // A piece painted by a class of its own, or in an element that is more than a direction.
      ['<bdo dir="ltr">{part}</bdo>', '<bdo dir="ltr" class="features__time">{part}</bdo>'],
      ['<bdo dir="ltr">{part}</bdo>', '<strong>{part}</strong>'],
      // Words beside the ones it is given, or more given to it, or another field.
      ['{:else}{copy}{/if}{/snippet}', '{:else}{copy}{CLOCK_RANGE}{/if}{/snippet}'],
      ['{@render prose(item.description)}', '{@render prose(item.description, item.title)}'],
      ['{@render prose(item.description)}', '{@render prose(item.title)}']
    ]) {
      expect(d.source!.includes(from), from).toBe(true);
      expect(problemsOf(d.source!.replace(from, to)), to).not.toEqual([]);
    }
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
    // A later rule changes only what it sets.
    expect(paintStyles(hero.rules, tone('muted'))).toEqual({ base: { background: { token: 'color.surface-alt' }, color: { token: 'color.text' } } });
    expect(paintStyles(hero.rules, tone('inverse'))).toEqual({ base: { background: { token: 'color.inverse' }, color: { token: 'color.on-inverse' } } });
    const both = { 'layout-wide+tone-dark@tablet': { opacity: 0.5 } };
    expect(paintStyles(both, (a) => ({ layout: 'wide', tone: 'dark' })[a] ?? '')).toEqual({ tablet: { opacity: 0.5 }, desktop: { opacity: 0.5 } });
    // Every condition is needed, the first as much as the last.
    expect(paintStyles(both, (a) => ({ layout: 'wide' })[a] ?? '')).toEqual({});
    expect(paintStyles(both, (a) => ({ tone: 'dark' })[a] ?? '')).toEqual({});
    expect(paintStyles({ 'base@wide': { opacity: 0.5 } }, () => '')).toBeNull();
  });
});
