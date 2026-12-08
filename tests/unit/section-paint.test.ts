/**
 * How a bundled theme's sections paint their text (`paint`, src/shared/section-paint.ts, #2200, #3809) is read from
 * each committed release's own Svelte source: each declared element is where the declaration says in the markup, with
 * its tag, classes, part hooks, words, list and slot, nothing undeclared between it and the root, and every element
 * that shows words or a slot declared; and every rule of the stylesheet that colours, fades, sizes, hides or moves one
 * of them is the declaration's rule, under the same options and screen sizes, in the same order. Strict on purpose:
 * markup or a selector it does not know is a problem, so a refreshed release's paint is a decision someone makes.
 *
 * The picture parts a section declares clipped (`clippedPictures`) are held to their frame the same way.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, StyleProps } from '@shared/types';
import { findTheme, listThemes } from '@catalogue/index';
import { parse } from 'svelte/compiler';
import { paintProblems, paintRuleKey, paintStyles, type PaintNode } from '@shared/section-paint';
import { clippedPicturesProblems } from '@shared/hover-presets';
import { bundledClippedPictures, bundledPaint, unmarkedSource } from '@engine/shipped-copy';
import { itemHeadingNames } from '@shared/item-heading';
import { FOUNDATION_PAINT } from './fixtures/foundation-paint';

/** Foundation's releases, whose reviewed exceptions (LEFT_OUT) were read in their own stylesheets. */
const PACKS = ['foundation', 'foundation-alt'];
/** Every theme the app bundles, whose sections' declared paint the contrast check reads. */
const BUNDLED = listThemes()
  .filter((t) => t.source === 'bundled')
  .map((t) => t.id);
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
    if (
      n.type === 'SnippetBlock' &&
      (n.expression as AstNode).type === 'Identifier' &&
      params?.length === 1 &&
      params[0].type === 'Identifier'
    )
      snippets.set(String((n.expression as AstNode).name), n);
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
        if (n.type === 'ExpressionTag')
          return (n.expression as AstNode).type === 'Identifier' && shown.has(String((n.expression as AstNode).name));
        if (n.type === 'IfBlock')
          return (
            plain(((n.consequent as AstNode).nodes as AstNode[]) ?? []) &&
            (!n.alternate || plain(((n.alternate as AstNode).nodes as AstNode[]) ?? []))
          );
        if (n.type === 'EachBlock' && (n.context as AstNode | null)?.type === 'Identifier' && !n.fallback) {
          shown.add(String((n.context as AstNode).name));
          return plain((n.body as AstNode).nodes as AstNode[]);
        }
        const attrs = (n.attributes as AstNode[] | undefined) ?? [];
        return (
          (n.type === 'RegularElement' &&
            (n.name === 'bdo' || n.name === 'bdi') &&
            attrs.every((a) => a.type === 'Attribute' && a.name === 'dir') &&
            plain((n.fragment as AstNode).nodes as AstNode[])) ||
          (n.type === 'RegularElement' && n.name === 'wbr' && !attrs.length)
        );
      });
    return plain((snippet.body as AstNode).nodes as AstNode[]);
  };
  /** The words an element shows: a property, an item's field, or something else. */
  const words = (e: AstNode | undefined, into: Seen) => {
    const read =
      e?.type === 'Identifier'
        ? { prop: String(e.name) }
        : e?.type === 'MemberExpression' && isId(e.object, 'item') && !e.computed
          ? { field: String((e.property as AstNode).name) }
          : { other: true };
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
        if (!isId(n.context, 'item') || !(n.expression as AstNode).name)
          problems.push(`{#each} at ${n.start} does not give each item of a property as \`item\`.`);
        read((n.body as AstNode).nodes as AstNode[], into, depth, String((n.expression as AstNode).name ?? '?'));
      } else if (n.type === 'RenderTag') {
        const call = member(n.expression as AstNode)!;
        const name = String((member(call.callee as AstNode) as AstNode | undefined)?.name ?? '');
        const snippet = (call.callee as AstNode).type === 'Identifier' ? snippets.get(name) : undefined;
        if (snippet) {
          // A snippet of the section's own given words to lay out shows them as its element's words.
          if (!laysOut(snippet) || (call.arguments as AstNode[]).length !== 1)
            problems.push(`{@render ${name}()} at ${n.start} shows more than the words it is given.`);
          words(((call.arguments as AstNode[]) ?? [])[0], into);
          continue;
        }
        if (into.slot !== undefined) problems.push(`.${into.classes[0]} renders more than one slot.`);
        into.slot = name.replace(/^slot_/, '');
      } else if (n.type === 'ExpressionTag') {
        words(n.expression as AstNode, into);
      } else if (
        n.type === 'SnippetBlock' &&
        depth === 0 &&
        nodes === ast.fragment.nodes &&
        snippets.get(String((n.expression as AstNode).name)) === n
      ) {
        // Read where it is rendered.
      } else if (
        n.type === 'ConstTag' ||
        n.type === 'SnippetBlock' ||
        n.type === 'HtmlTag' ||
        n.type === 'KeyBlock' ||
        n.type === 'AwaitBlock'
      ) {
        problems.push(`${n.type} at ${n.start} is not read.`);
      } else if (n.type === 'RegularElement' || n.type === 'SvelteElement' || n.type === 'Component') {
        const seen: Seen = { tag: String(n.name), classes: [], children: [] };
        if (n.type === 'SvelteElement') seen.tagProp = String(((n.tag as AstNode).name as string) ?? '?');
        if (
          (n.attributes as AstNode[]).some(
            (a) => a.type === 'ClassDirective' || a.type === 'StyleDirective' || (a.type === 'Attribute' && a.name === 'style')
          )
        )
          problems.push(`<${seen.tag}> at ${n.start} has a class or style directive.`);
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
          else if (
            m.type === 'MemberExpression' &&
            member(m.object as AstNode)?.type === 'MemberExpression' &&
            isId((member(m.object as AstNode) as AstNode).object, 'so_oi')
          )
            seen.itemPart = String((m.property as AstNode).name);
          // `so_px?.part && 'so-px'`, the parallax frame a placement turns on (#3504): it frames the picture and paints no text.
          else if (
            item.type === 'LogicalExpression' &&
            member(item.left as AstNode)?.type === 'MemberExpression' &&
            isId((member(item.left as AstNode) as AstNode).object, 'so_px') &&
            (item.right as AstNode).value === 'so-px'
          )
            continue;
          // The root's options (`hero--tone-${variant_tone}`) and what the page gives it; nothing else.
          else if (!(
            depth === 0 &&
            (item.type === 'TemplateLiteral' || isId(item, 'className') || (m.type === 'MemberExpression' && isId(m.object, 'so_o')))
          ))
            problems.push(`<${seen.tag}> at ${n.start} has a class this does not read.`);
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
    if (seen.tagProp !== model.text.tagProp)
      out.push(`${at}: its tag is ${seen.tagProp ?? seen.tag}, not the property ${model.text.tagProp}.`);
  } else if (model.text?.itemHeading) {
    // The item's heading the script derives from headingLevel, exactly as shared/item-heading.ts reads it.
    if (!seen.tagProp || !itemHeadingNames(parse(d.source ?? '', { modern: true }) as never, d.source ?? '').has(seen.tagProp))
      out.push(`${at}: its tag is ${seen.tagProp ?? seen.tag}, not an item's heading.`);
  } else if (seen.tag !== model.tag || seen.tagProp) out.push(`${at}: it is a <${seen.tagProp ?? seen.tag}>, not a <${model.tag}>.`);
  if (seen.classes.join(' ') !== model.classes.join(' ')) out.push(`${at}: its classes are "${seen.classes.join(' ')}".`);
  if (seen.part !== model.part) out.push(`${at}: its part hook is ${seen.part ?? 'none'}.`);
  // A part of a list's items takes each item's own class too, which its item styles reach it by.
  const listed = model.part && d.parts[model.part]?.list ? model.part : undefined;
  if (seen.itemPart !== listed) out.push(`${at}: its item hook is ${seen.itemPart ?? 'none'}.`);
  if (seen.each !== model.each) out.push(`${at}: it repeats over ${seen.each ?? 'nothing'}.`);
  if (seen.slot !== model.slot) out.push(`${at}: it renders the slot ${seen.slot ?? 'none'}.`);
  const words = model.text
    ? {
        ...(model.text.prop ? { prop: model.text.prop } : {}),
        ...(model.text.field ? { field: model.text.field } : {}),
        ...(model.text.rich ? { rich: true } : {})
      }
    : undefined;
  if (JSON.stringify(seen.text) !== JSON.stringify(words)) out.push(`${at}: it shows ${JSON.stringify(seen.text)}.`);
  // A slot's element renders only the slot, and a text's only its words.
  if ((model.slot || model.text) && seen.children.length) out.push(`${at}: it holds other elements too.`);
  for (const child of model.children ?? []) {
    const matches = seen.children.filter((c) => c.classes[0] === child.classes[0]);
    if (matches.length !== 1) out.push(`${at}: ${matches.length} child elements are .${child.classes[0]}.`);
    else out.push(...markupProblems(d, child, matches[0], at));
  }
  // Every element that shows words or a slot is read.
  for (const c of seen.children)
    if (holds(c) && !(model.children ?? []).some((m) => m.classes[0] === c.classes[0]))
      out.push(`${at}: .${c.classes[0] ?? c.tag} shows words or a slot the model leaves out.`);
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
  // The size and weight that win, the last of each.
  const last = (prop: string) => decls.filter((d) => d.prop === prop).at(-1);
  const size = /^var\(--so-text-([\w-]+)-size\)$/.exec(last('font-size')?.value ?? '')?.[1];
  // A text style is its size and its weight: a size of one with no weight of its own keeps the weight around it.
  const styled = size !== undefined && last('font-weight')?.value === `var(--so-text-${size}-weight)`;
  for (const { prop, value } of decls.filter((d) => (d.prop !== 'font-size' && d.prop !== 'font-weight') || d === last(d.prop))) {
    const color = /^var\(--so-(color-[\w-]+)\)$/.exec(value);
    const read = color ? { token: color[1].replace('color-', 'color.') } : value;
    if (prop === 'color') out.color = read;
    else if (prop === 'background' || prop === 'background-color') out.background = read;
    else if (prop === 'opacity') out.opacity = Number(value);
    else if (prop === 'font-size') {
      if (styled) out.textStyle = `text.${size}`;
      else if (size) out.fontSize = value;
      else out.textStyle = value;
    }
    // The weight of the text style its size is: the model's text style says both.
    else if (prop === 'font-weight' && !(styled && value === `var(--so-text-${size}-weight)`)) out.fontWeight = value;
    else if (prop === 'position') out.position = value;
    else if (/^(top|right|bottom|left|inset(-[a-z-]+)?)$/.test(prop)) {
      // A horizontal page's block and inline offsets, as the sides they set; the releases write one value for each.
      const sides: Record<string, string[]> = {
        inset: ['top', 'right', 'bottom', 'left'],
        'inset-block': ['top', 'bottom'],
        'inset-inline': ['left', 'right'],
        'inset-block-start': ['top'],
        'inset-block-end': ['bottom'],
        'inset-inline-start': ['left'],
        'inset-inline-end': ['right']
      };
      for (const side of sides[prop] ?? [prop]) out[side] = value;
    } else if (
      /^(background-image|background-clip|transform|translate|rotate|scale|filter|backdrop-filter|mix-blend-mode|visibility|-webkit-text-fill-color|content-visibility|zoom)$/.test(
        prop
      )
    )
      out[prop] = value;
    else if (prop === 'box-shadow' && /\binset\b/.test(value)) out.shadow = value;
    else if (prop === 'display' && /^(none|contents)$|var\(/.test(value)) out.display = value;
    // A reset or a shorthand that sets the colour or the size: no declaration says it, so the source never matches one.
    else if (prop === 'all' || prop === 'font') out[prop] = value;
  }
  return out as StyleProps;
}

/** Declarations Foundation's model leaves out on purpose, by component, class and property, with their exact value: for Foundation's releases only. */
const LEFT_OUT: Record<string, Record<string, string>> = {
  // A hairline ring at the panel's edge, inside its padding, not under its words.
  'cta.banner': {
    'cta__panel box-shadow':
      'inset 0 0 0 1px color-mix(in srgb, currentColor 10%, transparent), inset 0 1px 0 color-mix(in srgb, currentColor 8%, transparent)'
  }
};

/** The elements rich text renders its words in (shared/richtext.ts, the runtime's SoRichText). */
const RICH_TAGS = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'strong', 'em', 'a'];

/** The classes a compound selector requires of its element: those outside any brackets. */
const requiredClasses = (compound: string) =>
  [...compound.replace(/\((?:[^()]|\([^()]*\))*\)|\[[^\]]*\]/g, '').matchAll(/\.([\w-]+)/g)].map((m) => m[1]);

/**
 * The rules of a section's stylesheet that paint the modelled elements, keyed as the model keys them (by the options
 * a selector's `:where()` names and the screen size), each element's in the stylesheet's order.
 */
function stylesheetRules(
  source: string,
  d: ComponentDefinition,
  leftOut?: Record<string, string>
): { rules: Record<string, Record<string, StyleProps>>; problems: string[] } {
  const ast = parse(source, { modern: true }) as unknown as { css: { children: AstNode[] } };
  const model = d.paint!;
  const axes = Object.keys(d.variantAxes ?? {});
  /** Each modelled element's own class: the classes around it, and its parent's. */
  const around = new Map<string, { above: string[]; parent: string[] }>();
  /** The classes a modelled element writes after its own. */
  const secondary = new Set<string>();
  /** The tags a modelled element, or the rich text in one, may render with. */
  const tags = new Set<string>();
  const walk = (n: PaintNode, above: string[], parent: string[]) => {
    around.set(n.classes[0], { above, parent });
    n.classes.slice(1).forEach((c) => secondary.add(c));
    tags.add(n.tag);
    const chooses = n.text?.tagProp ? d.properties[n.text.tagProp] : undefined;
    if (chooses?.type === 'enum') chooses.options.forEach((o) => tags.add(o.value));
    if (n.text?.itemHeading) for (let i = 1; i <= 6; i++) tags.add(`h${i}`);
    if (n.text?.rich) RICH_TAGS.forEach((t) => tags.add(t));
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
    const decls = children
      .filter((c) => c.type === 'Declaration')
      .map((c) => ({ prop: String(c.property).toLowerCase(), value: String(c.value).replace(/\s+/g, ' ').trim() }));
    // A rule that paints, or that changes a site style under it.
    const paints = Object.keys(propsOf(decls)).length > 0 || decls.some((c) => /^--so-(color|text|font)/.test(c.prop));
    for (const selector of splitTop(prelude)) {
      const plain = selector.replace(/:global\(([^()]*)\)/g, '$1');
      const named = [...plain.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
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
      const required = requiredClasses(subject);
      // A rule by tag, or for every element, may paint a modelled one, which the model can't say.
      if (!required.length) {
        const tag = /^[a-z][\w-]*/i.exec(subject)?.[0].toLowerCase();
        if ((tag === undefined || tags.has(tag)) && paints)
          problems.push(`${selector}: it paints elements by their tag, which the model can't say.`);
        continue;
      }
      // One by a class a modelled element writes after its own: the model keys each element's rules by its own.
      const by = required.find((c) => secondary.has(c) && !around.has(c));
      if (by && paints)
        problems.push(`${selector}: .${by} is not the own class of the element it paints, which the model keys its rules by.`);
      if (!named.some((c) => around.has(c))) continue;
      if (/^\.[\w-]+:where\(:empty\)$/.test(subject)) continue; // An empty element shows no text.
      // A class, then only conditions that add no strength.
      const own = /^\.([\w-]+)((?::where\([^()]*(?:\([^()]*\))?[^()]*\))*)$/.exec(subject);
      if (!own) {
        if (paints) problems.push(`${selector}: its subject "${subject}" is not a class with :where() conditions.`);
        continue;
      }
      const subjectClass = own[1];
      // A rule on an element the model does not read, under one it does (a button in a modelled panel): not its paint.
      if (!around.has(subjectClass)) continue;
      const kept = decls.filter((c) => {
        if (/^--so-(color|text|font)/.test(c.prop)) problems.push(`${selector}: it sets the site style ${c.prop}.`);
        if (c.prop.startsWith('--')) return false;
        const left = leftOut?.[`${subjectClass} ${c.prop}`];
        return left === undefined || left !== c.value;
      });
      const props = propsOf(kept);
      // What paints nothing is not the model's, however it is written.
      if (!Object.keys(props).length) continue;
      if (/[+~]/.test(ancestry.replace(/\([^()]*\)/g, ''))) problems.push(`${selector}: a sibling combinator is not read.`);
      const conditions: string[] = [];
      for (const cls of named) {
        if (cls === subjectClass) continue;
        if (isOption(cls)) conditions.push(cls.slice(block.length + 2));
        else if (!around.get(subjectClass)!.above.includes(cls))
          problems.push(`${selector}: .${cls} is neither an option nor an element around .${subjectClass}.`);
      }
      // Each child combinator, in a condition too, joins an element to its own parent, or the root's options to the
      // root's child. A condition of its own is read as its elements in order; one on an element, as that element.
      const chain = plain
        .replace(/(^|[\s>]):where\(((?:[^()]|\([^()]*\))*)\)/g, '$1 $2 ')
        .replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '')
        .trim()
        .split(/\s*(>)\s*|\s+/)
        .filter(Boolean);
      for (let i = 1; i < chain.length - 1; i++) {
        if (chain[i] !== '>') continue;
        const left = [...chain[i - 1].matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
        const right = [...chain[i + 1].matchAll(/\.([\w-]+)/g)].map((m) => m[1]).find((c) => around.has(c));
        if (right === undefined) continue;
        const parent = around.get(right)!.parent;
        if (!parent.some((c) => left.includes(c)) && !(parent[0] === block && left.length && left.every(isOption)))
          problems.push(`${selector}: what it names before ">" is not .${right}'s parent.`);
      }
      // A condition on the element itself names only classes of its own or options, never other elements.
      for (const m of plain.matchAll(/(?<![\s>]|^):where\(((?:[^()]|\([^()]*\))*)\)/g))
        if (/[\s>]/.test(m[1].trim())) problems.push(`${selector}: :where(${m[1]}) on an element names others, which is not read.`);
      // Every condition is in a :where(), so the rule is as strong as the element's own class.
      if ((plain.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '').match(/[.#[]|:(?!where)/g) ?? []).length !== 1)
        problems.push(`${selector}: stronger than the element's own class.`);
      // Each condition is classes the model keys by, all of them: not a state, a choice of several or anything else.
      for (const m of plain.matchAll(/:where\(((?:[^()]|\([^()]*\))*)\)/g))
        if (!/^\.[\w-]+(?:\.[\w-]+)*(?:\s*>?\s*\.[\w-]+(?:\.[\w-]+)*)*$/.test(m[1].trim()))
          problems.push(`${selector}: :where(${m[1]}) is a condition the model can't say.`);
      const key = `${conditions.length ? conditions.sort().join('+') : 'base'}${size ?? ''}`;
      const into = (rules[subjectClass] ??= {});
      // A rule under conditions seen before, after another: the stylesheet's order is not the model's.
      if (Object.hasOwn(into, key) && last.get(subjectClass) !== key)
        problems.push(`${selector}: it comes after another rule with the same conditions as an earlier one.`);
      into[key] = { ...into[key], ...props };
      last.set(subjectClass, key);
    }
  };
  for (const n of ast.css?.children ?? []) {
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

const pack = (id: string) => {
  const theme = findTheme(id);
  if (!theme) throw new Error(`${id} is not registered.`);
  return theme;
};
const leftOutOf = (id: string, componentId: string) =>
  PACKS.includes(id) && Object.hasOwn(LEFT_OUT, componentId) ? LEFT_OUT[componentId] : undefined;
/** A declaration as JSON, its rules in their order: which of two rules that both apply wins depends on it. */
const ordered = (n: unknown) => JSON.stringify(n);

describe('how a bundled theme’s sections paint their text, held to each release’s source (#2200, #3809)', () => {
  const cases = BUNDLED.flatMap((id) =>
    pack(id)
      .components.filter((c) => c.paint)
      .map((c) => ({ pack: id, componentId: c.componentId }))
  );

  it.each(PACKS)('%s declares exactly how the Builder listed Foundation’s sections paint, before they declared it', (id) => {
    expect(BUNDLED).toEqual(expect.arrayContaining(PACKS));
    const declared = pack(id).components.filter((c) => c.paint);
    expect(declared.map((c) => c.componentId).sort()).toEqual(Object.keys(FOUNDATION_PAINT).sort());
    // A refresh that changes a declared section's markup changes its declaration, held to the source above: its entry
    // in the fixture follows it, so the diff shows what the contrast check now reads.
    const follow = (componentId: string) =>
      `${componentId}: the release declares otherwise than tests/unit/fixtures/foundation-paint.ts; once its source checks pass, update the fixture to match.`;
    for (const d of declared) {
      expect(d.paint, follow(d.componentId)).toEqual(FOUNDATION_PAINT[d.componentId]);
      expect(ordered(d.paint), follow(d.componentId)).toBe(ordered(FOUNDATION_PAINT[d.componentId]));
    }
  });

  it.each(cases)('$pack’s $componentId renders the elements its declaration reads', ({ pack: id, componentId }) => {
    const d = def(id, componentId);
    const model = d.paint!;
    expect(paintProblems(d)).toEqual([]);
    expect(bundledPaint(d)).toBe(model);
    // As a publication carries it too, its editor markers taken out.
    expect(bundledPaint({ ...d, source: unmarkedSource(d.source!) })).toBe(model);
    const { root, problems } = markup(d.source!);
    expect(problems).toEqual([]);
    expect(markupProblems(d, model, root, componentId)).toEqual([]);
    // Every part the declaration hooks is a part of the definition, on that element.
    const parts = (n: PaintNode): string[] => [...(n.part ? [n.part] : []), ...(n.children ?? []).flatMap(parts)];
    for (const pid of parts(model)) expect(d.parts[pid]?.nodeId, `${componentId}.${pid}`).toBe(pid);
  });

  it.each(cases)('$pack’s $componentId paints them with its declaration’s rules', ({ pack: id, componentId }) => {
    const d = def(id, componentId);
    const model = d.paint!;
    const axes = Object.keys(d.variantAxes ?? {});
    const { rules, problems } = stylesheetRules(d.source!, d, leftOutOf(id, componentId));
    expect(problems).toEqual([]);
    const modelled: Record<string, Record<string, StyleProps>> = {};
    const walk = (n: PaintNode) => {
      if (n.rules && Object.keys(n.rules).length)
        modelled[n.classes[0]] = Object.fromEntries(
          Object.entries(n.rules).map(([k, v]) => [
            k.split('@')[0].split('+').sort().join('+') + (k.includes('@') ? `@${k.split('@')[1]}` : ''),
            v
          ])
        );
      n.children?.forEach(walk);
    };
    walk(model);
    // In the stylesheet's order, which decides which of two rules that both apply wins.
    const inOrder = (r: Record<string, Record<string, StyleProps>>) =>
      Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Object.entries(v)]));
    expect(inOrder(modelled)).toEqual(inOrder(rules));
    // Each option a rule names is one the section offers.
    for (const r of Object.values(modelled))
      for (const key of Object.keys(r))
        for (const c of key.split('@')[0].split('+'))
          if (c !== 'base')
            expect(
              axes.some((a) => c.startsWith(`${a}-`) && Object.hasOwn(d.variantAxes![a].options, c.slice(a.length + 1))),
              `${componentId} ${c}`
            ).toBe(true);
  });

  it('finds a release that paints otherwise than its declaration', () => {
    const d = def('foundation', 'hero.split');
    const model = d.paint!;
    const problemsOf = (source: string) => {
      const { root, problems } = markup(source);
      const css = stylesheetRules(source, d);
      return [
        ...problems,
        ...markupProblems(d, model, root, 'hero.split'),
        ...css.problems,
        ...(JSON.stringify(css.rules) === JSON.stringify(stylesheetRules(d.source!, d).rules) ? [] : ['rules differ'])
      ];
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
      // A reset, a shorthand that sets the size, a display it may take, or a text style's size with no weight of its own.
      [style, '.hero__lead { all: unset; }\n</style>'],
      [style, '.hero__lead { font: 700 1rem/1 serif; }\n</style>'],
      [style, '.hero__lead { display: var(--lead-display, none); }\n</style>'],
      ['font-weight: var(--so-text-lead-weight);', ''],
      // Markup: a second value, a wrapper around the heading, a class directive, an item named otherwise.
      ['{heading}</svelte:element>', '{heading}{lead}</svelte:element>'],
      [
        "<div class={['hero__content', so_o?.content]}>",
        '<div class={[\'hero__content\', so_o?.content]}><div class="hero__wrap"><p class="hero__extra">{heading}</p></div>'
      ],
      ["class={['hero__lead', so_o?.lead]}", "class={['hero__lead', so_o?.lead]} class:washed={true}"]
    ])
      expect(edit(from, to), to).not.toEqual([]);
    // Rules a declaration could be written to match, painting otherwise than any declaration can say: by tag, for every
    // element, by a class an element writes after its own, in a state, under one of several options, or through a
    // parent that is not the element's.
    for (const [to, why] of [
      [':global(h2) { color: #fff !important; }', /by their tag/],
      ['h1 { color: #fff; }', /by their tag/],
      ['p:not(.legal) { color: #fff; }', /by their tag/],
      ['* { color: #fff; }', /by their tag/],
      ['.so-section { color: #fff; }', /\.so-section is not the own class/],
      ['.hero__lead:where(:hover) { color: #fff; }', /:where\(:hover\) is a condition the model can't say/],
      [':where(.hero--tone-inverse, .hero--tone-muted) .hero__lead { color: #fff; }', /is a condition the model can't say/],
      [':where(.hero > .hero__content) .hero__lead { color: #fff; }', /is not \.hero__content's parent/]
    ] as const)
      expect(stylesheetRules(d.source!.replace(style, `${to}\n</style>`), d).problems.join(' '), to).toMatch(why);
    // Rules that paint nothing are not held to how they are written; a site style changed in a state is.
    expect(stylesheetRules(d.source!.replace(style, '.hero__lead:where(:not(.compact)) { margin: 0; }\n</style>'), d).problems).toEqual([]);
    expect(stylesheetRules(d.source!.replace(style, '.hero:hover { --so-color-text: #fff; }\n</style>'), d).problems).not.toEqual([]);
    expect(
      stylesheetRules(
        d.source!.replace(style, '.hero__lead:where(.hero--tone-inverse > .hero__content .hero__lead) { color: #fff; }\n</style>'),
        d
      ).problems.join(' ')
    ).toMatch(/names others/);
    // The size that wins is the last one written.
    expect(
      stylesheetRules(
        d.source!.replace('font-weight: var(--so-text-lead-weight);', 'font-weight: var(--so-text-lead-weight);\n\t\tfont-size: 16px;'),
        d
      ).rules
    ).not.toEqual(stylesheetRules(d.source!, d).rules);
    // Rich text's own elements are painted by tag too.
    const text = def('foundation', 'content.text');
    expect(
      stylesheetRules(text.source!.replace(style, '.text__body :global(a) { color: #fff; }\n</style>'), text).problems.join(' ')
    ).toMatch(/by their tag/);
  });

  it('reads a snippet of the section’s own where it is rendered, only while it lays out the words it is given (#3184)', () => {
    const d = def('foundation', 'features.grid');
    const problemsOf = (source: string) => {
      const { root, problems } = markup(source);
      return [...problems, ...markupProblems(d, d.paint!, root, 'features.grid')];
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

  it('describes nothing for a section changed from what its theme ships, whatever it declares', () => {
    const d = def('foundation', 'hero.split');
    expect(bundledPaint({ ...d, source: `${d.source}\n` })).toBeUndefined();
    expect(bundledPaint({ ...d, kind: 'code', owner: 'project' } as ComponentDefinition)).toBeUndefined();
    // A declaration of the project's own counts for nothing: only the app's own copy is read.
    expect(bundledPaint({ ...d, paint: { ...d.paint!, rules: {} } })).toBeUndefined();
    expect(bundledPaint({ ...d, provenance: { ...d.provenance!, pack: 'nope' } })).toBeUndefined();
  });

  it('applies a section’s rules for the options chosen, a later rule winning where both apply', () => {
    const hero = FOUNDATION_PAINT['hero.split'];
    const tone = (t: string) => (axis: string) => (axis === 'tone' ? t : 'default');
    expect(paintStyles(hero.rules, tone('default'))).toEqual({
      base: { background: { token: 'color.background' }, color: { token: 'color.text' } }
    });
    // A later rule changes only what it sets.
    expect(paintStyles(hero.rules, tone('muted'))).toEqual({
      base: { background: { token: 'color.surface-alt' }, color: { token: 'color.text' } }
    });
    expect(paintStyles(hero.rules, tone('inverse'))).toEqual({
      base: { background: { token: 'color.inverse' }, color: { token: 'color.on-inverse' } }
    });
    const both = { 'layout-wide+tone-dark@tablet': { opacity: 0.5 } };
    expect(paintStyles(both, (a) => ({ layout: 'wide', tone: 'dark' })[a] ?? '')).toEqual({
      tablet: { opacity: 0.5 },
      desktop: { opacity: 0.5 }
    });
    // Every condition is needed, the first as much as the last.
    expect(paintStyles(both, (a) => ({ layout: 'wide' })[a] ?? '')).toEqual({});
    expect(paintStyles(both, (a) => ({ tone: 'dark' })[a] ?? '')).toEqual({});
    expect(paintStyles({ 'base@wide': { opacity: 0.5 } }, () => '')).toBeNull();
  });

  it('lets a later rule for every size win over an earlier one for a screen size, as the stylesheet’s order does', () => {
    // `.x { color }` inside a tablet query, then `:where(.x--tone-dark) .x { color }`: on a tablet in the dark tone, the later rule wins.
    const later = { 'base@tablet': { color: '#111111' }, 'tone-dark': { color: '#eeeeee' } };
    expect(paintStyles(later, (a) => (a === 'tone' ? 'dark' : ''))).toEqual({
      base: { color: '#eeeeee' },
      tablet: { color: '#eeeeee' },
      desktop: { color: '#eeeeee' }
    });
    expect(paintStyles(later, () => '')).toEqual({ tablet: { color: '#111111' }, desktop: { color: '#111111' } });
    // A tablet rule after a desktop one wins on desktops too; a desktop rule after a tablet one only there.
    expect(paintStyles({ 'base@desktop': { opacity: 0.5 }, 'base@tablet': { opacity: 0.7 } }, () => '')).toEqual({
      desktop: { opacity: 0.7 },
      tablet: { opacity: 0.7 }
    });
    expect(paintStyles({ 'base@tablet': { opacity: 0.7 }, 'base@desktop': { opacity: 0.5 } }, () => '')).toEqual({
      tablet: { opacity: 0.7 },
      desktop: { opacity: 0.5 }
    });
    expect(paintRuleKey('layout-sticky-split+tone-dark@phone')).toEqual({
      options: [
        ['layout', 'sticky-split'],
        ['tone', 'dark']
      ],
      sizes: ['phone']
    });
    for (const key of ['base@tablet@junk', 'tone', 'tone-', '-dark', '@tablet', 'tone-dark+', 'base@wide'])
      expect(paintRuleKey(key), key).toBeNull();
  });
});

describe('a paint declaration the pack loader can read (#3809)', () => {
  const hero = () => structuredClone(def('foundation', 'hero.split'));
  const grid = () => structuredClone(def('foundation', 'features.grid'));
  /** Hero's declaration with `change` made to it. */
  const problemsOf = (change: (paint: PaintNode & Record<string, unknown>, d: ComponentDefinition) => void, d = hero()) => {
    change(d.paint as PaintNode & Record<string, unknown>, d);
    return paintProblems(d).join(' ');
  };
  /** The element of a declaration with `cls`, wherever it sits. */
  const find = (p: PaintNode, cls: string): PaintNode | undefined =>
    p.classes[0] === cls ? p : p.children?.reduce<PaintNode | undefined>((hit, c) => hit ?? find(c, cls), undefined);
  const heading = (p: PaintNode) => find(p, 'hero__heading')!;

  it('reads every bundled declaration, and refuses one on a managed design', () => {
    for (const id of BUNDLED) for (const d of pack(id).components) expect(paintProblems(d), `${id} ${d.componentId}`).toEqual([]);
    expect(paintProblems({ ...hero(), kind: 'managed' })).toEqual([
      'only a code component declares paint; a managed design is read from its own tree.'
    ]);
  });

  it.each<[string, (p: PaintNode & Record<string, unknown>, d: ComponentDefinition) => void, RegExp]>([
    ['a key an element doesn’t take', (p) => (p.colour = 'red'), /the root has “colour”, which an element doesn’t take/],
    ['no classes', (p) => (p.classes = []), /the root has no list of class names/],
    ['a class that is no class name', (p) => (p.classes = ['hero', 'a b']), /the root has no list of class names/],
    ['no tag', (p) => (p.tag = '<b>'), /the root has no tag/],
    [
      'a rule for an option the section lacks',
      (p) => (p.rules!['tone-nope'] = { opacity: 0.5 }),
      /a rule for “tone-nope”, which is not one of the component’s options/
    ],
    ['a rule key it can’t read', (p) => (p.rules!['base@wide'] = { opacity: 0.5 }), /a rule keyed “base@wide”/],
    ['a style property the Inspector lacks', (p) => (p.rules!.base = { colour: 'red' } as never), /sets colour: Unknown style property/],
    ['a colour the Inspector can’t read', (p) => (p.rules!.base = { color: { token: 'space.md' } }), /sets color: /],
    [
      'a part the section lacks',
      (p) => (heading(p).part = 'nope'),
      /carries the part hook “nope”, which is not one of the component’s parts/
    ],
    [
      'words of a property the section lacks',
      (p) => (heading(p).text = { prop: 'nope' }),
      /shows “nope”, which is not one of the component’s properties/
    ],
    ['words of a field outside a repeat', (p) => (heading(p).text = { field: 'title' }), /shows a field of an item outside a repeat/],
    ['words of no property', (p) => (heading(p).text = {}), /shows neither one property nor one field/],
    ['a tag from a property the section lacks', (p) => (heading(p).text = { prop: 'heading', tagProp: 'nope' }), /tag comes from “nope”/],
    ['a slot the section lacks', (p) => (p.children![0].slot = 'nope'), /renders “nope”, which is not one of the component’s slots/],
    [
      'words and elements',
      (p) => (heading(p).children = [{ tag: 'span', classes: ['x'] }]),
      /shows words or a slot, so holds no other elements/
    ],
    ['a repeat over no list', (p) => (p.children![0].each = 'heading'), /repeats over “heading”, which is not a list property/],
    ['a repeat at the root', (p) => (p.each = 'heading'), /the root can’t repeat over a list/],
    // Words the check would not read: a number, plain words read as rich text, or a tag no text takes.
    [
      'words of a number',
      (p, d) => {
        d.properties.count = { type: 'number', label: 'Count', default: 3 } as never;
        heading(p).text = { prop: 'count' };
      },
      /shows a number property, which is not plain words/
    ],
    [
      'rich words of plain text',
      (p) => (heading(p).text = { prop: 'heading', rich: true }),
      /shows a string property, which is not rich text/
    ],
    ['words in a tag no text takes', (p) => (heading(p).tag = 'label'), /shows words in a <label>, which is not a text’s tag/],
    [
      'a tag from a property of no text tags',
      (p) => (heading(p).text = { prop: 'heading', tagProp: 'heading' }),
      /tag comes from “heading”, which is not a choice of text tags/
    ],
    // Values of no shape, named without being asked to describe themselves.
    ['a part that is no name', (p) => (heading(p).part = { toString: 5 } as never), /carries the part hook “an object”/],
    ['a style value of no shape', (p) => (p.rules!.base = { opacity: null } as never), /sets opacity: not a style value/],
    // A text style and a size or weight of the element's own: which shows depends on where each is set.
    [
      'a text style beside a weight',
      (p) => (heading(p).rules = { base: { textStyle: 'text.h1' }, 'base@tablet': { fontWeight: '700' } }),
      /sets a text style and a size or weight of its own/
    ],
    [
      'a size beside a text style',
      (p) => (heading(p).rules = { base: { fontSize: '24px', textStyle: 'text.h1' } }),
      /sets a text style and a size or weight of its own/
    ]
  ])('refuses %s', (_, change, reason) => {
    expect(problemsOf(change)).toMatch(reason);
  });

  it('reads a value of any shape the Inspector takes, a switch among them', () => {
    expect(problemsOf((p) => (heading(p).rules = { base: { hidden: true } }))).toBe('');
  });

  it('refuses a list’s part outside its list, a repeat in a repeat and a field its items lack', () => {
    expect(problemsOf((p) => (find(p, 'features__grid')!.part = 'card'), grid())).toMatch(
      /carries the part “card”, repeated for each item of “items”, outside that list/
    );
    expect(problemsOf((p) => (find(p, 'features__title')!.each = 'items'), grid())).toMatch(/repeats inside another repeat/);
    expect(problemsOf((p) => (find(p, 'features__text')!.text = { field: 'nope' }), grid())).toMatch(
      /shows “nope”, which is not a field of “items” items/
    );
  });

  it('refuses a tree too deep or too large to read, without walking all of it', () => {
    let deep: PaintNode = { tag: 'span', classes: ['leaf'] };
    for (let i = 0; i < 5000; i++) deep = { tag: 'div', classes: [`d${i}`], children: [deep] };
    expect(paintProblems({ ...hero(), paint: deep })).toEqual(['paint nests elements more than 24 deep.']);
    const wide: PaintNode = {
      tag: 'div',
      classes: ['w'],
      children: Array.from({ length: 20 }, (_, i) => ({
        tag: 'div',
        classes: [`r${i}`],
        children: Array.from({ length: 30 }, (_, j) => ({ tag: 'span', classes: [`c${i}-${j}`] }))
      }))
    };
    expect(paintProblems({ ...hero(), paint: wide })).toEqual(['paint describes more than 400 elements.']);
  });
});

/** A picture's frame: the classes its markup always gives it, and every class it may be given. */
interface Frame {
  always: string[];
  maybe: string[];
  /** Every class the picture itself may be given, the runtime's own included. */
  picture: string[];
}

/** The classes the runtime's `SoImage` gives what it renders (generator/runtime-files.ts). */
const PICTURE_CLASSES = ['so-img', 'so-img--placeholder', 'so-img-frame', 'so-img-mask'];

/** Whether an expression is a part's hook, `so_o?.part` or `so_oi?.[item.id]?.part` (any part when `part` is undefined). */
function isHook(item: AstNode | null | undefined, part?: string): boolean {
  const m = member(item ?? undefined);
  if (m?.type !== 'MemberExpression' || m.computed || (part !== undefined && String((m.property as AstNode).name) !== part)) return false;
  const object = member(m.object as AstNode);
  return isId(object, 'so_o') || (object?.type === 'MemberExpression' && isId(member(object.object as AstNode), 'so_oi'));
}

/**
 * The classes an element's markup gives it: always, and every one it may be given (a class directive, a conditional
 * one, an object's keys). `unknown` when one of them can't be read: held in a variable, built from a value, or spread.
 */
function classesOf(n: AstNode): { always: string[]; maybe: string[]; unknown: boolean } {
  const always: string[] = [];
  const maybe: string[] = [];
  let unknown = (n.attributes as AstNode[]).some((a) => a.type === 'SpreadAttribute');
  const words = (s: string) => s.split(/\s+/).filter(Boolean);
  /** The classes an entry of a class list may give: only strings, conditionally chosen ones and an object's static keys are read. */
  const entry = (e: AstNode | null): void => {
    if (!e || isHook(e)) return;
    if (e.type === 'Literal' && typeof e.value === 'string') maybe.push(...words(e.value));
    else if (e.type === 'TemplateLiteral' && !(e.expressions as AstNode[]).length)
      maybe.push(...words(String(((e.quasis as AstNode[])[0]?.value as { cooked?: string })?.cooked ?? '')));
    else if (e.type === 'ConditionalExpression') [e.consequent, e.alternate].forEach((x) => entry(x as AstNode));
    else if (e.type === 'LogicalExpression' && e.operator === '&&') entry(e.right as AstNode);
    else if (e.type === 'ArrayExpression') (e.elements as Array<AstNode | null>).forEach(entry);
    else if (e.type === 'ObjectExpression')
      for (const p of e.properties as AstNode[]) {
        const key = p.key as AstNode | undefined;
        if (p.type !== 'Property' || p.computed || !key) unknown = true;
        else maybe.push(...words(key.type === 'Identifier' ? String(key.name) : String(key.value)));
      }
    else if (!(e.type === 'Literal' && (e.value === null || typeof e.value === 'boolean'))) unknown = true;
  };
  for (const a of n.attributes as AstNode[]) {
    if (a.type === 'ClassDirective') maybe.push(String(a.name));
    if (a.type !== 'Attribute' || a.name !== 'class') continue;
    const value = a.value as AstNode | AstNode[] | true;
    const parts = Array.isArray(value) ? value : value !== true ? [value] : [];
    parts.forEach((t, i) => {
      if (t.type === 'Text') {
        // Words joined to a value beside them (`frame{wide ? '--wide' : ''}`) are a fragment of a class, not one.
        const data = String(t.data);
        if ((parts[i - 1]?.type === 'ExpressionTag' && /^\S/.test(data)) || (parts[i + 1]?.type === 'ExpressionTag' && /\S$/.test(data)))
          unknown = true;
        always.push(...words(data));
      }
      const e = t.type === 'ExpressionTag' ? (t.expression as AstNode) : undefined;
      if (e?.type === 'Literal' && typeof e.value === 'string') always.push(...words(e.value));
      for (const item of e?.type === 'ArrayExpression' ? (e.elements as Array<AstNode | null>) : [])
        if (item?.type === 'Literal' && typeof item.value === 'string') always.push(...words(item.value));
      if (e) entry(e);
    });
  }
  return { always, maybe: [...new Set([...always, ...maybe])], unknown };
}

/** Each element a picture part's `SoImage` sits directly in, as the classes its markup gives it; problems for what this doesn't read. */
function pictureFrames(source: string, part: string): { frames: Frame[]; problems: string[] } {
  const ast = parse(source, { modern: true }) as unknown as { fragment: { nodes: AstNode[] } };
  const frames: Frame[] = [];
  const problems: string[] = [];
  /** How many of the part's hooks a node's class list carries. */
  const hooks = (n: AstNode) => {
    const cls = (n.attributes as AstNode[]).find((a) => a.type === 'Attribute' && a.name === 'class');
    const v =
      Array.isArray(cls?.value) && (cls.value as AstNode[]).length === 1
        ? (cls.value as AstNode[])[0]
        : (cls?.value as AstNode | undefined);
    const e = v?.type === 'ExpressionTag' ? (v.expression as AstNode) : undefined;
    return (e?.type === 'ArrayExpression' ? (e.elements as Array<AstNode | null>) : []).filter((item) => isHook(item, part)).length;
  };
  /** Styles of an element's own, inline or spread onto it, which no stylesheet rule shows. */
  const styled = (n: AstNode) =>
    (n.attributes as AstNode[]).some(
      (a) => a.type === 'StyleDirective' || a.type === 'SpreadAttribute' || (a.type === 'Attribute' && a.name === 'style')
    );
  let read = 0;
  const visit = (nodes: AstNode[] | undefined, parent: AstNode | undefined): void => {
    for (const n of nodes ?? []) {
      if (n.type === 'RegularElement' || n.type === 'SvelteElement' || n.type === 'Component') {
        const carried = hooks(n);
        read += carried;
        if (n.type === 'Component' && carried) {
          if (n.name !== 'SoImage') problems.push(`<${String(n.name)}> at ${n.start} carries the part ${part}, and is no SoImage.`);
          else if (parent?.type !== 'RegularElement' && parent?.type !== 'SvelteElement')
            problems.push(`the ${part} picture at ${n.start} sits in no element of the section's own.`);
          else {
            if (styled(parent) || styled(n))
              problems.push(`the ${part} picture at ${n.start}, or its frame, is given styles or attributes this doesn't read.`);
            const frame = classesOf(parent);
            if (frame.unknown) problems.push(`the ${part} picture's frame at ${parent.start} is given classes this can't read.`);
            const picture = classesOf(n);
            if (picture.unknown) problems.push(`the ${part} picture at ${n.start} is given classes this can't read.`);
            frames.push({ always: frame.always, maybe: frame.maybe, picture: [...picture.maybe, ...PICTURE_CLASSES] });
          }
        } else if (n.type !== 'Component' && carried)
          problems.push(`<${String(n.name)}> at ${n.start} carries the part ${part}, and is no SoImage.`);
        visit((n.fragment as AstNode).nodes as AstNode[], n);
      } else if (n.type === 'IfBlock') {
        visit((n.consequent as AstNode).nodes as AstNode[], parent);
        if (n.alternate) visit((n.alternate as AstNode).nodes as AstNode[], parent);
      } else if (n.type === 'EachBlock') {
        visit((n.body as AstNode).nodes as AstNode[], parent);
        if (n.fallback) visit((n.fallback as AstNode).nodes as AstNode[], parent);
      } else if (n.type === 'KeyBlock') visit((n.fragment as AstNode).nodes as AstNode[], parent);
      // A snippet is rendered elsewhere, and an awaited block when it settles: what is around them is not read here.
      else if (n.type === 'SnippetBlock') visit((n.body as AstNode).nodes as AstNode[], undefined);
      else if (n.type === 'AwaitBlock')
        for (const k of ['pending', 'then', 'catch']) if (n[k]) visit((n[k] as AstNode).nodes as AstNode[], undefined);
    }
  };
  visit(ast.fragment.nodes, undefined);
  // Every hook of the part, in the script or the markup, is one read above: one held elsewhere (a derived class, a
  // snippet's argument) may put the picture anywhere. So is every use of the hooks: passed on whole or bound to another
  // name, they can't be followed.
  let all = 0;
  const seen = new WeakSet<object>();
  const scan = (v: unknown, parent: AstNode | undefined, grand: AstNode | undefined): void => {
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) return v.forEach((x) => scan(x, parent, grand));
    const n = v as AstNode;
    if (typeof n.type !== 'string') return Object.values(n).forEach((x) => scan(x, parent, grand));
    if (n.type === 'Identifier' && (n.name === 'so_o' || n.name === 'so_oi')) {
      const value = parent?.value as AstNode | undefined;
      // In the props' destructuring, each hook keeps its own name.
      const bound =
        parent?.type === 'Property' &&
        grand?.type === 'ObjectPattern' &&
        (isId(value, String(n.name)) || (value?.type === 'AssignmentPattern' && isId(value.left, String(n.name))));
      const defaulted = parent?.type === 'AssignmentPattern' && parent.left === n && grand?.type === 'Property';
      // A type's or an object's key of that name is no use of the hook.
      const named =
        (String(parent?.type ?? '').startsWith('TS') && parent?.expression !== n) ||
        (parent?.type === 'Property' && grand?.type !== 'ObjectPattern' && parent.key === n && !parent.computed && !parent.shorthand);
      const used =
        parent?.type === 'MemberExpression' &&
        parent.object === n &&
        (n.name === 'so_o' ? !parent.computed : grand?.type === 'MemberExpression' && grand.object === parent && !grand.computed);
      if (!bound && !defaulted && !named && !used)
        problems.push(`${String(n.name)} at ${n.start} is used otherwise than as a part's class.`);
    }
    if (n.type === 'MemberExpression' && isHook(n, part)) all++;
    for (const [k, x] of Object.entries(n)) if (k !== 'metadata') scan(x, n, parent);
  };
  scan(ast, undefined, undefined);
  if (all !== read) problems.push(`the part ${part}'s class is given ${all - read} time(s) where this doesn't read it.`);
  return { frames, problems };
}

const CLIPPING = /^(?:hidden|clip)(?:\s+(?:hidden|clip))?$/;

/**
 * Why a frame may not clip what spills out of it at every size: no rule for every size, one of the classes its markup
 * always gives it alone, clips it; or a rule that may reach it (any whose subject requires only classes it may be
 * given, or none), at any size, under any option, takes the clip away or the box with it; or one that may reach the
 * picture takes it out of the frame's box.
 */
function frameProblems(source: string, frame: Frame): string[] {
  const ast = parse(source, { modern: true }) as unknown as { css: { children: AstNode[] } };
  const problems: string[] = [];
  const clipped = new Set<string>();
  const rule = (r: AstNode, top: boolean) => {
    const prelude = source.slice((r.prelude as AstNode).start, (r.prelude as AstNode).end);
    const children = (r.block as AstNode).children as AstNode[];
    // Whatever it is written for, a rule or a query nested in it may reach the frame under a selector of its own.
    if (children.some((c) => c.type !== 'Declaration')) problems.push(`${prelude}: a rule nested in it is not read.`);
    const decls = children
      .filter((c) => c.type === 'Declaration')
      .map((c) => ({
        prop: String(c.property).toLowerCase(),
        value: String(c.value)
          .replace(/\s+/g, ' ')
          .replace(/\s*!important$/i, '')
          .trim()
          .toLowerCase()
      }));
    for (const selector of splitTop(prelude)) {
      const plain = selector.replace(/:global\(([^()]*)\)/g, '$1').trim();
      let depth = 0;
      let cut = 0;
      for (let i = 0; i < plain.length; i++) {
        const c = plain[i];
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        else if (depth === 0 && /[\s>+~]/.test(c)) cut = i + 1;
      }
      const subject = plain.slice(cut);
      // A pseudo-element is a box of its own, inside the element.
      if (subject.includes('::')) continue;
      const required = requiredClasses(subject);
      // A subject that requires a class the element is never given is another element's.
      const reaches = (classes: string[]) => required.every((c) => classes.includes(c));
      if (reaches(frame.maybe))
        for (const { prop, value } of decls) {
          if (/^overflow(-[xy]|-inline|-block)?$/.test(prop)) {
            if (!CLIPPING.test(value)) problems.push(`${selector} sets ${prop}: ${value}.`);
            else if (
              top &&
              cut === 0 &&
              /^overflow(-[xy])?$/.test(prop) &&
              required.length === 1 &&
              subject === `.${required[0]}` &&
              frame.always.includes(required[0])
            )
              for (const axis of prop === 'overflow' ? ['x', 'y'] : [prop.slice(-1)]) clipped.add(axis);
          }
          if (prop === 'overflow-clip-margin' && !/^0(px)?$/.test(value)) problems.push(`${selector} sets ${prop}: ${value}.`);
          if (prop === 'all') problems.push(`${selector} sets all: ${value}.`);
          if (prop === 'display' && /\b(contents|none)\b|var\(|^(inline|initial|inherit|unset|revert|revert-layer)$/.test(value))
            problems.push(`${selector} sets display: ${value}.`);
        }
      if (reaches(frame.picture))
        for (const { prop, value } of decls)
          if (prop === 'position' && !/^(static|relative|sticky)$/.test(value))
            problems.push(`${selector} sets position: ${value}, which may take the picture out of its frame.`);
    }
  };
  const block = (nodes: AstNode[], top: boolean) => {
    for (const n of nodes) {
      if (n.type === 'Rule') rule(n, top);
      else if (n.type === 'Atrule' && n.name !== 'keyframes' && n.block) block(((n.block as AstNode).children as AstNode[]) ?? [], false);
    }
  };
  block(ast.css?.children ?? [], true);
  if (!clipped.has('x') || !clipped.has('y'))
    problems.push(`no rule for every size on .${frame.always[0] ?? '?'} alone clips what spills out of it.`);
  return problems;
}

/** Each part's frames, and every problem with them. */
const framedProblems = (source: string, part: string): string[] => {
  const { frames, problems } = pictureFrames(source, part);
  if (!frames.length) problems.push(`no SoImage carries the part ${part}.`);
  for (const f of frames)
    problems.push(...(f.always.length ? frameProblems(source, f) : [`the ${part} picture's frame has no class of its own.`]));
  return problems;
};

describe('the pictures a bundled section declares clipped sit in a frame that clips them (#3492, #3809)', () => {
  const cases = BUNDLED.flatMap((id) =>
    pack(id).components.flatMap((c) => (c.clippedPictures ?? []).map((part) => ({ pack: id, componentId: c.componentId, part })))
  );

  it.each(PACKS)('%s declares exactly the pictures the Builder listed by hand, before they declared them', (id) => {
    const declared = Object.fromEntries(
      pack(id)
        .components.filter((c) => c.clippedPictures)
        .map((c) => [c.componentId, c.clippedPictures])
    );
    expect(declared).toEqual({ 'features.bento': ['featuredImage', 'cardImage'], 'block.feature': ['image'] });
  });

  it.each(cases)('$pack’s $componentId draws $part in a frame that clips it at every size', ({ pack: id, componentId, part }) => {
    const d = def(id, componentId);
    expect(clippedPicturesProblems(d)).toEqual([]);
    expect(bundledClippedPictures(d)).toContain(part);
    expect(framedProblems(d.source!, part)).toEqual([]);
  });

  it('finds a release whose frame no longer clips, or whose picture moved out of it', () => {
    const bento = def('foundation', 'features.bento').source!;
    const feature = def('foundation', 'block.feature').source!;
    expect(framedProblems(bento, 'cardImage')).toEqual([]);
    const style = '</style>';
    for (const [source, part, from, to] of [
      // Undone at a size, under an option, by a tag, or with its box taken away.
      [bento, 'cardImage', style, '@media (min-width: 1024px) { .bento__card { overflow: visible; } }\n</style>'],
      [bento, 'cardImage', style, ':where(.bento--tone-inverse) .bento__card { overflow-y: auto; }\n</style>'],
      [bento, 'featuredImage', style, '.bento__grid > li { overflow: visible; }\n</style>'],
      [bento, 'cardImage', style, '.bento__card:where(:hover) { overflow: visible !important; }\n</style>'],
      [bento, 'cardImage', style, '@container (min-width: 20rem) { .bento__card { display: contents; } }\n</style>'],
      [feature, 'image', 'overflow: clip;', 'overflow-x: clip;'],
      [feature, 'image', 'overflow: clip;', ''],
      // The picture in a frame of its own, or in no element of the section's.
      [feature, 'image', '<div class="feature__media">', '<div class="feature__media"><div class="feature__frame">'],
      [feature, 'image', "class={['feature__image', so_o?.image]}", "class={['feature__image', so_o?.other]}"]
    ] as const) {
      expect(source.includes(from), from).toBe(true);
      const changed = to.startsWith('<div class="feature__media"><div')
        ? source.replace(from, to).replace(/(<SoImage \{image\}[^\n]*\n)(\t*<\/div>)/, '$1</div>$2')
        : source.replace(from, to);
      expect(framedProblems(changed, part), to).not.toEqual([]);
    }
    // A class it may be given, its picture taken out of its box, a query nested in its rule, a frame reset or given styles
    // inline, or the same part drawn again outside it: directly, by a class held in the script, or a snippet's argument.
    const flush: [string, string] = ["<li class={['bento__card',", "<li class:flush={variant_tone === 'inverse'} class={['bento__card',"];
    const script = "import SoImage from '../runtime/Image.svelte';";
    const media = '<div class="feature__media">';
    for (const [source, part, edits] of [
      [bento, 'cardImage', [flush, [style, '.bento :global(.flush).bento__card { overflow: visible; }\n</style>']]],
      [bento, 'cardImage', [flush, [style, ':global(.flush) { overflow: visible; }\n</style>']]],
      [bento, 'cardImage', [[style, '.bento__card :global(.bento__card-image) { position: fixed; inset: 0; }\n</style>']]],
      [feature, 'image', [[style, '.feature__media { @media (min-width: 1024px) { overflow: visible; } }\n</style>']]],
      [feature, 'image', [[style, '.feature__media { overflow-clip-margin: 40px; }\n</style>']]],
      [feature, 'image', [[style, '.feature__media { overflow-inline: visible; }\n</style>']]],
      [feature, 'image', [[style, '.feature__media { all: unset; }\n</style>']]],
      [feature, 'image', [[media, '<div class="feature__media" style="display: contents">']]],
      [feature, 'image', [[media, `<SoImage {image} class={['feature__image', so_o?.image]} />${media}`]]],
      [
        feature,
        'image',
        [
          [script, `${script}\n\tconst loose = $derived(so_o?.image);`],
          [media, `<SoImage {image} class={loose} />${media}`]
        ]
      ],
      [feature, 'image', [[media, `{#snippet pic(cls)}<SoImage {image} class={cls} />{/snippet}{@render pic(so_o?.image)}${media}`]]],
      // A rule by tag that only excludes a class, a class an object gives it or one this can't read, styles on the picture
      // or a runtime class of it, a display that drops the clip, or a hook bound to another name.
      [feature, 'image', [[style, 'div:not(.uncropped) { overflow: visible; }\n</style>']]],
      [
        feature,
        'image',
        [
          [media, "<div class={['feature__media', { flush: compact }]}>"],
          [style, '.flush { overflow: visible; }\n</style>']
        ]
      ],
      [feature, 'image', [[media, "<div class={['feature__media', mods]}>"]]],
      [feature, 'image', [['<SoImage {image} eager={so_eager}', '<SoImage {image} style="position: fixed" eager={so_eager}']]],
      [feature, 'image', [[style, '.feature__media :global(.so-img) { position: absolute; }\n</style>']]],
      [feature, 'image', [[style, '.feature__media { display: INLINE; }\n</style>']]],
      [feature, 'image', [[style, '.feature__media { display: initial; }\n</style>']]],
      [
        feature,
        'image',
        [
          ['so_o = undefined,', 'so_o = undefined, so_o: hooks,'],
          [media, `<SoImage {image} class={hooks?.image} />${media}`]
        ]
      ],
      [feature, 'image', [[style, '.feature__media[data-label="media.full"] { overflow: visible; }\n</style>']]],
      [feature, 'image', [[media, "<div class=\"feature__media{wide ? '--wide' : ''}\">"]]]
    ] as Array<[string, string, Array<[string, string]>]>) {
      let changed = source;
      for (const [from, to] of edits) {
        expect(changed.includes(from), from).toBe(true);
        changed = changed.replace(from, to);
      }
      expect(framedProblems(changed, part), edits.at(-1)![1]).not.toEqual([]);
    }
    // A pseudo-element's box hidden, a rule for a class the frame is never given, or its class written as an expression,
    // leaves the frame's own clip as it was.
    expect(framedProblems(feature.replace(style, '.feature__media::before { display: none; }\n</style>'), 'image')).toEqual([]);
    expect(framedProblems(feature.replace(style, '.feature__media.compact { overflow: visible; }\n</style>'), 'image')).toEqual([]);
    expect(framedProblems(feature.replace(media, "<div class={'feature__media'}>"), 'image')).toEqual([]);
  });

  it('refuses a declaration that names no picture part of the section', () => {
    const feature = def('foundation', 'block.feature');
    expect(clippedPicturesProblems({ ...feature, clippedPictures: ['nope'] })).toEqual([
      'clippedPictures: “nope” is not one of the component’s parts.'
    ]);
    expect(clippedPicturesProblems({ ...feature, clippedPictures: ['image', 'image'] })).toEqual(['clippedPictures names “image” twice.']);
    expect(clippedPicturesProblems({ ...feature, clippedPictures: ['link'] })).toEqual([
      'clippedPictures: “link” is not a picture part whose controls take Zoom image.'
    ]);
    expect(clippedPicturesProblems({ ...feature, clippedPictures: 'image' as never })).toEqual([
      'clippedPictures must be a list of at most 20 picture part IDs.'
    ]);
    for (const styleControls of [{ length: 1 }, 'zoom opacity transform'])
      expect(
        clippedPicturesProblems({ ...feature, parts: { ...feature.parts, image: { ...feature.parts.image, styleControls } as never } })
      ).toEqual(['clippedPictures: “image” has no list of style controls.']);
    expect(clippedPicturesProblems({ ...feature, kind: 'managed' })).toEqual([
      'only a code component declares clippedPictures; a managed design shows its frames in its own tree.'
    ]);
    // A changed section, or a project's own copy, declares nothing that counts.
    expect(bundledClippedPictures({ ...feature, source: `${feature.source}\n` })).toEqual([]);
    expect(bundledClippedPictures({ ...feature, clippedPictures: ['image', 'link'] })).toEqual([]);
  });
});
