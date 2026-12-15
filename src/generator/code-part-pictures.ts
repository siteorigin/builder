/**
 * Where the picture a code component's part shows is set, when the part doesn't show one property just as it is held
 * (#6440): a photograph that takes turns with others (`{#each slides as slide}`), a phone's picture standing in for a
 * missing one, a logo made decorative beside the name. Its image expression is followed back, through the loops and
 * constants around it and the names the script works out, to the properties it can come from.
 *
 * Read from the source alone and never run, so this names where a picture may come from, for the Inspector to lead
 * to. Nothing is changed through it: which one property a part shows exactly is codePartImageProps' to say.
 */
import type { ComponentDefinition, PropSchema } from '@shared/types';
import { codePartTagsAt } from '@shared/code-text';
import { outcomes } from './checks';
import { braceEnd, tagAttrs } from '@shared/component-tag';

/** A property holding a picture: an image of its own, or an image field of an object property or of a list's items. */
export type PictureSource = { prop: string; field?: string };

const NAME = '[A-Za-z_$][\\w$]*';
/** Calls whose argument only tests, orders or counts what they are called on. */
const ASKS = /\.\s*(?:filter|find|findLast|findIndex|some|every|sort|toSorted|slice|at|includes|indexOf)\s*\($/;

const blank = (s: string) => s.replace(/[^\n]/g, ' ');

/** Code with its comments and the words of its strings blanked out, every offset kept; a template's `${…}` stays. */
function plain(code: string): string {
  let out = '';
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === '/' && (code[i + 1] === '/' || code[i + 1] === '*')) {
      const line = code[i + 1] === '/';
      const end = code.indexOf(line ? '\n' : '*/', i + 2);
      const to = end < 0 ? code.length : line ? end : end + 2;
      out += blank(code.slice(i, to));
      i = to - 1;
    } else if (c === '"' || c === "'" || c === '`') {
      out += ' ';
      // Only a template runs past its line: a quote in a regular expression never takes the code after it.
      for (i++; i < code.length && code[i] !== c && (c === '`' || code[i] !== '\n'); i++) {
        const end = c === '`' && code.startsWith('${', i) ? braceEnd(code, i + 1) : -1;
        if (end > 0) {
          out += `  ${plain(code.slice(i + 2, end - 1))} `;
          i = end - 1;
        } else if (code[i] === '\\' && i + 1 < code.length) {
          out += '  ';
          i++;
        } else out += code[i] === '\n' ? '\n' : ' ';
      }
      if (i < code.length) out += code[i] === '\n' ? '\n' : ' ';
    } else out += c;
  }
  return out;
}

/** Just past the bracket that closes the one at `from`, in plain code; its end when it never closes. */
function closes(code: string, from: number): number {
  let depth = 0;
  for (let i = from; i < code.length; i++) {
    if ('([{'.includes(code[i])) depth++;
    else if (')]}'.includes(code[i]) && --depth === 0) return i + 1;
  }
  return code.length;
}

/** Where the expression starting at `from` ends in plain code: a `;`, a `,` or a bracket not its own, or a line it doesn't run on to. */
function expressionEnd(code: string, from: number): number {
  for (let i = from; i < code.length; i++) {
    const c = code[i];
    if ('([{'.includes(c)) i = closes(code, i) - 1;
    else if (')]};,'.includes(c)) return i;
    else if (c === '\n') {
      const before = code.slice(from, i).trimEnd();
      const runsOn = !before || /(?:[-+*/%&|?:=<>,.([{!]|=>)$/.test(before) || /^\s*(?:[?:.&|+*/%)\]=<>]|-(?!-))/.test(code.slice(i));
      if (!runsOn) return i;
    }
  }
  return code.length;
}

/** The parts of a list in plain code, between its own commas. */
function listed(code: string): string[] {
  const out: string[] = [];
  for (let from = 0; from <= code.length;) {
    let to = from;
    while (to < code.length && code[to] !== ',') to = '([{'.includes(code[to]) ? closes(code, to) : to + 1;
    out.push(code.slice(from, to));
    from = to + 1;
  }
  return out;
}

/** What an expression's value can be: each branch of its `?:`, the last of its `&&`s, either side of its `||` and `??`. */
function values(expr: string): string[] {
  // `$derived(…)` is what it is given.
  const rune = /^\s*\$(?:derived|state)(?:\.raw)?\s*(?:<[^()]*>)?\s*\(/.exec(expr);
  if (rune && !expr.slice(closes(expr, rune[0].length - 1)).trim()) return values(expr.slice(rune[0].length, expr.lastIndexOf(')')));
  return outcomes(expr).flatMap((e) => {
    const sides: string[] = [];
    let from = 0;
    for (let i = 0; i < e.length; i++) {
      if ('([{'.includes(e[i])) i = closes(e, i) - 1;
      else if (e.startsWith('&&', i)) from = ++i + 1;
      else if (e.startsWith('||', i) || e.startsWith('??', i)) {
        sides.push(e.slice(from, i));
        from = ++i + 1;
      }
    }
    sides.push(e.slice(from));
    return sides.length === 1 && sides[0] === e ? [e] : sides.flatMap(values);
  });
}

/** The names a pattern gives (`item`, `{ image, alt: words }`, `[first, ...rest]`): read wide, keys among them. */
const given = (pattern: string) => pattern.match(new RegExp(NAME, 'g')) ?? [];

const escaped = (name: string) => name.replace(/\$/g, '\\$');

/**
 * Plain code with, of each picture written out (`{ ...logo, alt: other.alt }`), only what gives its file kept: what it
 * copies, or a file of its own instead (`{ ...logo, src: photo.src }`).
 */
function picturesOnly(code: string): string {
  let e = code;
  for (let i = 0; i < e.length; i++) {
    if (e[i] !== '{') continue;
    const end = closes(e, i) - 1;
    const entries: Array<[number, number]> = [];
    for (let from = i + 1; from < end;) {
      let to = from;
      while (to < end && e[to] !== ',') to = '([{'.includes(e[to]) ? closes(e, to) : to + 1;
      entries.push([from, to]);
      from = to + 1;
    }
    // The last to give a file wins, as in the code: a spread after `src` replaces it, unless it is
    // settings written there (`...{ alt }`, `...(wide ? { alt } : {})`).
    const copy = ([from, to]: [number, number]) => /^\s*\.\.\.\s*[\w$]/.test(e.slice(from, to));
    const file = entries.findLastIndex(([from, to]) => /^\s*(?:src|srcset|sources)\s*(?::|$)/.test(e.slice(from, to)));
    const copies = entries.slice(file + 1).filter(copy);
    const kept = copies.length ? copies : entries.slice(file, file + 1);
    if (file < 0 && !copies.length) continue;
    for (const [from, to] of entries) if (!kept.some((k) => k[0] === from)) e = e.slice(0, from) + blank(e.slice(from, to)) + e.slice(to);
  }
  return e;
}

/** A bracket that names a place in the list before it (`pictures[0]`, `slides?.[current]`), not a list of its own. */
const SUBSCRIPT = /(?:[\w$)\]]|\?\.)\s*$/;

/** A function's parameters, up to its body: an arrow's (with the type it says it returns, if any) or a `function`'s. */
const FUNCTION = new RegExp(`(?:(${NAME})\\s*|\\(((?:[^()]|\\([^()]*\\))*)\\)\\s*(?::[^=;(){}?]+)?)=>|\\bfunction\\b[^(]*\\(([^)]*)\\)`);

/** A function's body with the bodies of the functions inside it blanked out, whose returns are theirs. */
function ownCode(body: string): string {
  let e = body;
  const heads = new RegExp(FUNCTION, 'g');
  for (let m = heads.exec(e); m; m = heads.exec(e)) {
    const at = m.index + m[0].length + e.slice(m.index + m[0].length).search(/\S|$/);
    if (e[at] === '{') e = e.slice(0, at) + blank(e.slice(at, closes(e, at))) + e.slice(closes(e, at));
  }
  return e;
}

/**
 * An expression with what is not its value blanked out: a function's own parameters wherever its body uses them, the
 * test a `.filter(…)` makes, and the place an index names. A function with a body gives what it returns, each apart;
 * the constants in it are followed by name, as the script's own are.
 */
function valueOnly(expr: string): { value: string; returned: string[] } {
  let e = picturesOnly(expr);
  const returned: string[] = [];
  const without = (code: string, names: string[]) =>
    names.reduce((x, n) => x.replace(new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.)${escaped(n)}(?![\\w$])`, 'g'), blank), code);
  const cut = (asks: (before: string, c: string) => boolean) => {
    for (let i = 0; i < e.length; i++) {
      if (!'(['.includes(e[i]) || !asks(e.slice(0, i), e[i])) continue;
      const to = closes(e, i) - 1;
      e = e.slice(0, i + 1) + blank(e.slice(i + 1, to)) + e.slice(to);
    }
  };
  // A test's own function is left out whole, before what any function returns is read.
  cut((before, c) => c === '(' && ASKS.test(`${before}(`));
  const heads = new RegExp(FUNCTION, 'g');
  for (let m = heads.exec(e); m; m = heads.exec(e)) {
    const start = m.index + m[0].length;
    const body = start + e.slice(start).search(/\S|$/);
    const block = e[body] === '{';
    const end = block ? closes(e, body) : expressionEnd(e, body);
    const inner = without(e.slice(body, end), given(m[1] ?? m[2] ?? m[3] ?? ''));
    if (block)
      for (const r of ownCode(inner).matchAll(/\breturn\b/g)) {
        const at = r.index + r[0].length;
        returned.push(inner.slice(at, expressionEnd(inner, at)));
      }
    e = e.slice(0, m.index) + blank(e.slice(m.index, body)) + (block ? blank(inner) : inner) + e.slice(end);
    heads.lastIndex = start;
  }
  cut((before, c) => c === '[' && SUBSCRIPT.test(before));
  return { value: e, returned };
}

/** The markup with its scripts, styles and comments blanked out, and the script's plain code. */
function split(source: string): { markup: string; script: string } {
  let script = '';
  const markup = source
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (whole, tag: string, body: string) => {
      if (tag.toLowerCase() === 'script') script += `${plain(body)}\n;`;
      return blank(whole);
    });
  return { markup, script };
}

/** The component's properties by the name its script takes each by (`let { image: photo } = $props()`), and the script without them. */
function propsOf(script: string, def: ComponentDefinition): { props: Map<string, string>; script: string } {
  const props = new Map(Object.keys(def.properties ?? {}).map((p) => [p, p]));
  for (const m of script.matchAll(/\b(?:let|const)\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const end = closes(script, open);
    const call = /^[^=;]*=\s*\$props\s*\(\s*\)/.exec(script.slice(end));
    if (!call) continue;
    for (const key of [...props.keys()]) {
      const renamed = new RegExp(`(?:^|[,{])\\s*${escaped(key)}\\s*:\\s*(${NAME})`).exec(script.slice(open, end));
      if (!renamed) continue;
      props.delete(key);
      props.set(renamed[1], key);
    }
    return {
      props,
      script: script.slice(0, m.index) + blank(script.slice(m.index, end + call[0].length)) + script.slice(end + call[0].length)
    };
  }
  return { props, script };
}

/** Every expression the script gives a name: its declaration, what it is set to, what is pushed into it, the list a loop takes it from. */
function givenInScript(script: string, name: string): string[] {
  const n = escaped(name);
  const out: string[] = [];
  const take = (re: RegExp): void => {
    for (const m of script.matchAll(re)) {
      const at = m.index + m[0].length;
      out.push(script.slice(at, expressionEnd(script, at)));
    }
  };
  take(new RegExp(`(?<![\\w$.])${n}\\s*=(?![=>])`, 'g'));
  take(new RegExp(`\\b(?:const|let)\\s+${n}\\s*:[^=;]+=(?![=>])`, 'g'));
  take(new RegExp(`(?<![\\w$.])${n}\\.(?:push|unshift)\\(`, 'g'));
  take(new RegExp(`\\b(?:const|let)\\s+${n}\\s+of\\b`, 'g'));
  // Taken apart from another value: `const { image: first } = featured`, `const [first] = pictures`.
  for (const m of script.matchAll(/\b(?:const|let)\s*(?=[{[])/g)) {
    const open = m.index + m[0].length;
    const end = closes(script, open);
    const is = /^\s*=(?!=)/.exec(script.slice(end));
    if (is && (given(script.slice(open, end)) as string[]).includes(name)) {
      const at = end + is[0].length;
      out.push(script.slice(at, expressionEnd(script, at)));
    }
  }
  for (const m of script.matchAll(new RegExp(`\\bfunction\\s+${n}\\s*\\(`, 'g'))) {
    const params = closes(script, m.index + m[0].length - 1);
    const body = script.indexOf('{', params);
    if (body >= 0) out.push(script.slice(m.index, closes(script, body)));
  }
  return out;
}

/** Names the markup gives around a place in it, with the expression they come from, or the snippet that is called with them. */
type Given = { names: string[]; expr: string; snippet?: string };

/** The names the loops and constants around a place in the markup give, innermost last, each with the expression it comes from. */
function givenAround(markup: string, at: number): Given[] {
  const open: Given[][] = [[]];
  for (let i = 0; i < at; i++) {
    if (markup[i] !== '{') continue;
    const end = braceEnd(markup, i);
    if (end < 0 || end > at) continue;
    const inner = plain(markup.slice(i + 1, end - 1)).trim();
    i = end - 1;
    if (/^#/.test(inner)) {
      const each = /^#each\s+([\s\S]+?)\s+as\s+([\s\S]+)$/.exec(inner);
      const snippet = /^#snippet\s+([\w$]+)\s*\(([\s\S]*)\)$/.exec(inner);
      // What a promise gives can't be told here: those names lead nowhere.
      const awaited = /^#await\s[\s\S]*?\s(?:then|catch)\s([\s\S]+)$/.exec(inner)?.[1];
      if (each) open.push([{ names: given(each[2].replace(/\([\s\S]*\)\s*$/, '')), expr: each[1] }]);
      else if (snippet) open.push([{ names: given(snippet[2]), expr: snippet[2], snippet: snippet[1] }]);
      else open.push(awaited ? [{ names: given(awaited), expr: '' }] : []);
    } else if (/^:(?:then|catch)\s/.test(inner)) {
      open[open.length - 1].push({ names: given(inner.replace(/^:\w+/, '')), expr: '' });
    } else if (/^\//.test(inner)) {
      if (open.length > 1) open.pop();
    } else {
      const made = /^@const\s+([\s\S]+?)\s*=(?![=>])([\s\S]+)$/.exec(inner);
      if (made) open[open.length - 1].push({ names: given(made[1]), expr: made[2] });
    }
  }
  return open.flat();
}

/**
 * What a snippet's parameter is given where the markup renders it (`{#snippet print(step)}`, `{@render print(item)}`),
 * each with the names around that place. None for a parameter taken apart, which can't be told.
 */
function givenToSnippet(markup: string, snippet: string, params: string, name: string): Array<{ expr: string; around: Given[] }> {
  const place = listed(params).findIndex((p) => new RegExp(`^\\s*${escaped(name)}\\s*(?:[:=]|$)`).test(p));
  if (place < 0) return [];
  return [...markup.matchAll(new RegExp(`\\{@render\\s+${escaped(snippet)}\\s*(?:\\?\\.)?\\(`, 'g'))].flatMap((m) => {
    const tag = plain(markup.slice(m.index + 1, braceEnd(markup, m.index) - 1));
    const open = m[0].length - 2;
    const arg = listed(tag.slice(open + 1, closes(tag, open) - 1))[place];
    return arg?.trim() ? [{ expr: arg, around: givenAround(markup, m.index) }] : [];
  });
}

/** Every image field of an object's or a list's fields. */
const imageFields = (fields: Record<string, PropSchema> | undefined) =>
  Object.entries(fields ?? {}).flatMap(([f, s]) => (s?.type === 'image' ? [f] : []));

const read = new WeakMap<ComponentDefinition, { source: string; parts: Map<string, PictureSource[]> }>();

/**
 * The properties the picture of a code component's part can come from, in the order the component declares them: none
 * when the part is no picture, or when its picture is none of the component's own (a post feed's, one fixed in the code).
 */
export function codePartPictureSources(def: ComponentDefinition, partId: string): PictureSource[] {
  if (def.kind !== 'code' || !def.source || partId === 'root' || !Object.hasOwn(def.parts, partId)) return [];
  let known = read.get(def);
  if (known?.source !== def.source) read.set(def, (known = { source: def.source, parts: new Map() }));
  let found = known!.parts.get(partId);
  if (!found) known!.parts.set(partId, (found = readSources(def, def.source, partId)));
  return found;
}

function readSources(def: ComponentDefinition, source: string, partId: string): PictureSource[] {
  const { markup, script: whole } = split(source);
  const { props, script } = propsOf(whole, def);
  const fields = new Map<string, Set<string>>();
  /** Every field read on the way (`item.wide`), which says which of a list's pictures is meant when it holds several. */
  const asked = new Set<string>();
  const seen = new Set<string>();
  // Code that leads on without end, or nearly, is given up on: the picture's own section is still a step away.
  let left = 500;
  const follow = (expr: string, around: Given[]) => {
    if (left-- <= 0) return;
    for (const value of values(expr)) {
      const { value: e, returned } = valueOnly(value);
      for (const r of returned) follow(r, around);
      for (const m of e.matchAll(new RegExp(`\\.\\s*(${NAME})`, 'g'))) asked.add(m[1]);
      for (const m of e.matchAll(new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.)${NAME}`, 'g'))) {
        const name = m[0];
        const rest = e.slice(m.index + name.length);
        // A key of an object written here (`{ alt: '' }`) is no name of its own.
        if (/^\s*:/.test(rest) && /[{,]\s*$/.test(e.slice(0, m.index))) continue;
        const local = around.findLastIndex((x) => x.names.includes(name));
        if (local >= 0) {
          const { snippet, expr: from } = around[local];
          const key = `${local}:${snippet ?? ''}:${snippet ? name : ''}:${from}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (snippet) for (const x of givenToSnippet(markup, snippet, from, name)) follow(x.expr, x.around);
          else follow(around[local].expr, around.slice(0, local));
          continue;
        }
        const prop = props.get(name);
        if (prop !== undefined) {
          const schema = def.properties[prop];
          const field = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/.exec(rest)?.[1];
          const own =
            schema?.type === 'object'
              ? field !== undefined && Object.hasOwn(schema.fields, field)
                ? imageFields({ [field]: schema.fields[field] })
                : imageFields(schema.fields)
              : schema?.type === 'list' && !schema.feed
                ? imageFields(schema.fields)
                : [];
          if (schema?.type === 'image' || own.length) fields.set(prop, new Set([...(fields.get(prop) ?? []), ...own]));
          continue;
        }
        if (seen.has(name)) continue;
        seen.add(name);
        for (const x of givenInScript(script, name)) follow(x, []);
      }
    }
  };
  for (const { at, name, text } of codePartTagsAt(source, partId)) {
    if (name !== 'SoImage' && name !== 'img') continue;
    const image = tagAttrs(text, name.length + 1)?.attrs.get(name === 'img' ? 'src' : 'image');
    if (image && 'expr' in image) follow(plain(image.expr), givenAround(markup, at));
  }
  return Object.keys(def.properties ?? {}).flatMap((prop): PictureSource[] => {
    const own = fields.get(prop);
    if (!own) return [];
    const all = [...own];
    if (def.properties[prop].type === 'image') return [{ prop }];
    const meant = def.properties[prop].type === 'list' && all.length > 1 ? all.filter((f) => asked.has(f)) : all;
    return (meant.length ? meant : all).map((field) => ({ prop, field }));
  });
}
