/**
 * An MDX post's text as plain Markdown (#2130). A real MDX parser says where its code is (import and export lines,
 * `{expressions}`, component tags), and only those are cut from the source, so everything else reads as Markdown
 * does: the words inside a component are kept, and code spans and fences stay as written.
 */
import { fromMarkdown } from 'mdast-util-from-markdown';
import { mdxFromMarkdown } from 'mdast-util-mdx';
import { mdxjs } from 'micromark-extension-mdxjs';

interface Node {
  type: string;
  value?: string | null | object;
  name?: string | null;
  attributes?: Array<{ type: string; name?: string; value?: unknown }>;
  children?: Node[];
  position?: { start: { offset?: number; column: number }; end: { offset?: number } };
}

export interface MdxText {
  text: string;
  /** What was left out, in plain words. */
  notes: string[];
}

/** The most components named in a note; the rest are counted. */
const NAMED = 5;
/** HTML elements that never have a closing tag. */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

const start = (n: Node) => n.position!.start.offset!;
const end = (n: Node) => n.position!.end.offset!;
const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Lines of a component's children brought back to the margin: indented in MDX is not code, as it is in Markdown. Only
 * the file's own text is moved, once: what a component inside has already moved stays where it put it.
 */
const dedent = (text: string, by: number) => (by ? text.replace(new RegExp(`\n[ \t]{1,${by}}`, 'g'), '\n') : text);

/** Throws, with where, when `source` is not MDX that can be read. */
export function readMdx(source: string): MdxText {
  const tree = fromMarkdown(source, { extensions: [mdxjs()], mdastExtensions: [mdxFromMarkdown()] }) as unknown as Node;
  const components = new Set<string>();
  let statements = 0;
  let expressions = 0;

  /** `source` from `from` to `to`, each of `children` within it as it reads without its code. */
  // With `own`, each child is brought back by its own indentation, so one at the margin keeps what is under it.
  const splice = (from: number, to: number, children: Node[], contained: boolean, margin: number, own = false): string => {
    let out = '';
    let at = from;
    for (const child of children) {
      const by = own ? child.position!.start.column - 1 : margin;
      out += dedent(source.slice(at, start(child)), by) + read(child, contained, by);
      at = end(child);
    }
    return out + dedent(source.slice(at, to), margin);
  };

  /** `contained`: inside a quote or a list, whose lines carry a mark of their own that stays. */
  const read = (n: Node, contained: boolean, margin: number): string => {
    if (n.type === 'mdxjsEsm') {
      statements +=
        source
          .slice(start(n), end(n))
          .split('\n')
          .filter((l) => /^(?:import|export)\b/.test(l)).length || 1;
      return '';
    }
    if (n.type === 'mdxFlowExpression' || n.type === 'mdxTextExpression') {
      const code = String(n.value ?? '').trim();
      // A comment says nothing to a reader, and a quoted space is how MDX writes one.
      if (/^(?:\/\*(?:[^*]|\*(?!\/))*\*\/\s*)*$/.test(code)) return '';
      if (/^(["'])\s*\1$/.test(code)) return ' ';
      expressions++;
      return '';
    }
    const inside = contained || n.type === 'blockquote' || n.type === 'list';
    const children = n.children ?? [];
    if (n.type !== 'mdxJsxFlowElement' && n.type !== 'mdxJsxTextElement')
      return children.length ? splice(start(n), end(n), children, inside, margin) : dedent(source.slice(start(n), end(n)), margin);

    const first = children[0];
    const last = children[children.length - 1];
    const block = n.type === 'mdxJsxFlowElement' && !inside;
    // What lies between the tags and what they hold: its lines and their marks are the file's own. A line break
    // inside the opening tag, between its attributes, is not one of them.
    const lead = first ? source.slice(start(n), start(first)) : '';
    const trail = last ? source.slice(end(last), end(n)) : '';
    // Read back from what it holds, once: the tag's closing `>`, then the line break and any quote marks.
    let from = lead.length;
    while (from && /[\s>]/.test(lead[from - 1])) from--;
    const run = lead.slice(from);
    // The first `>` that ends its line: a quote mark before the closing one has that one after it.
    const close = />(?=[ \t]*\n)/.exec(run);
    const before = dedent(close ? run.slice(close.index + 1) : '', margin);
    const closing = trail.lastIndexOf('</');
    const after = dedent(trail.slice(0, Math.max(0, closing)).replace(/[ \t]+$/, ''), margin);
    const own = block && !!before;
    const inner = first ? splice(start(first), end(last), children, inside, own ? first.position!.start.column - 1 : margin, own) : '';

    // A component (`<Chart>`, `<ui.Note>`, `<>`) is code: only what it holds stays.
    const name = n.name ?? '';
    if (!name || /^[A-Z]|\./.test(name)) {
      if (name) components.add(name);
      return block ? `\n\n${inner}\n\n` : `${before}${inner}${after}`;
    }
    // An HTML element is kept, with the attributes written as plain text.
    let attributes = '';
    for (const a of n.attributes ?? []) {
      if (a.type !== 'mdxJsxAttribute' || (a.value !== null && a.value !== undefined && typeof a.value !== 'string')) {
        expressions++;
        continue;
      }
      const key = a.name === 'className' ? 'class' : a.name === 'htmlFor' ? 'for' : a.name!;
      attributes += typeof a.value === 'string' ? ` ${key}="${escape(a.value)}"` : ` ${key}`;
    }
    const open = `<${name}${attributes}>`;
    if (VOID.has(name.toLowerCase())) return open;
    // On lines of their own, what it holds is Markdown, as MDX reads it: blank lines keep it from being taken as HTML.
    return block && before ? `${open}\n\n${inner}\n\n</${name}>` : `${open}${before}${inner}${after}</${name}>`;
  };

  const text = splice(0, source.length, tree.children ?? [], false, 0);
  const left: string[] = [];
  if (components.size) {
    const named = [...components].slice(0, NAMED).map((c) => `<${c.slice(0, 60)}>`);
    const rest = components.size - named.length;
    left.push(
      `the ${components.size === 1 ? 'component' : 'components'} ${named.join(', ')}${rest ? ` and ${rest} more` : ''} (any words inside ${components.size === 1 ? 'it' : 'them'} are kept)`
    );
  }
  if (statements) left.push(plural(statements, 'import or export line', 'import or export lines'));
  if (expressions) left.push(plural(expressions, 'value written as code', 'values written as code'));
  const list = left.length > 1 ? `${left.slice(0, -1).join('; ')}; and ${left[left.length - 1]}` : left[0];
  return { text, notes: list ? [`Left out its MDX code: ${list}.`] : [] };
}
