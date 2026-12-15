/**
 * Which of a code component's images its `<SoImage>` tags show (#6521). A component often shows a picture under another
 * name, so values are followed from its properties through its script and markup: names and `$derived`, either way a
 * condition goes, lists filtered, mapped, grouped or given a default, functions, loops, `{@const}` and snippets.
 *
 * Every value a name ever gets counts, in any order, so the answer is what may be shown. A picture a condition only
 * asks about, or one used as anything but a picture (a video's poster), is not shown.
 */
import type { AnyNode, Expression, Function as FunctionNode, Pattern, Program, SpreadElement, Super } from 'acorn';
import { scriptParser } from './script-parser';

/** A value of a property: the property itself (`image`), a field of it (`featured.image`) or of its items (`items[].image`). */
interface Field {
  kind: 'field';
  path: string;
}
/** An object, array, Map or Set the component makes. */
interface Made {
  kind: 'made';
  /** Its own fields; `sure` when nothing spread in after one may replace it. */
  keys: Map<string, { values: Values; sure: boolean }>;
  /** What is spread into it. */
  from: Values;
  /** Its items, an array's or a Map's values. */
  each: Values;
  map: boolean;
}
interface Fun {
  kind: 'fun';
  node: Pick<FunctionNode, 'params'>;
  scope: Scope;
  returns: Values;
}
type Value = Field | Made | Fun;
type Values = Set<Value>;

interface Scope {
  names: Map<string, Values>;
  parent: Scope | null;
  fun: Fun | null;
}

/** The markup's parts that name or pass on values, as nested as it writes them. */
type Part =
  | { kind: 'block'; body: Part[] }
  | { kind: 'each'; list: Expression; item: Pattern | null; body: Part[] }
  | { kind: 'snippet'; name: string; node: FunctionNode; body: Part[] }
  | { kind: 'const'; id: Pattern; value: Expression }
  | { kind: 'run'; value: Expression };

/** A `<SoImage>` tag: where it starts, and the expressions that give its image. */
export interface ImageTag {
  at: number;
  exprs: string[];
}

const NONE: Values = new Set();
/** The most expressions read for one component, many times what the largest theme component takes. */
const WORK = 250_000;
/** Methods that give back the list they are called on, some of it or in another order. */
const SAME_LIST = new Set(['filter', 'slice', 'sort', 'reverse', 'toSorted', 'toReversed', 'splice', 'toSpliced', 'values']);
const ONE_ITEM = new Set(['find', 'findLast', 'at', 'pop', 'shift', 'get']);
/** Methods that answer about a list, or add to it, and hand none of it on. */
const NO_VALUE = new Set('forEach some every findIndex findLastIndex indexOf lastIndexOf includes join keys has delete test'.split(' '));
const ADDS = new Set(['push', 'unshift', 'add', 'set']);

/** The images each tag may show, by path (`image`, `featured.image`, `items.image`); null when its code can't be followed. */
export function shownImages(source: string, markup: string, tags: readonly ImageTag[]): Map<string, number[]> | null {
  const acorn = scriptParser();
  if (!acorn) return null;
  const programs: Program[] = [];
  try {
    // Acorn reads JavaScript: a TypeScript script throws here.
    for (const m of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/g))
      programs.push(acorn.parse(m[1], { ecmaVersion: 'latest', sourceType: 'module' }));
  } catch {
    return null;
  }
  const at = (text: string, pos = 0): Expression | null => {
    try {
      return acorn.parseExpressionAt(text, pos, { ecmaVersion: 'latest', sourceType: 'module' });
    } catch {
      return null;
    }
  };
  const images = new Map(tags.map((t) => [t.at, t.exprs.flatMap((e) => at(`(${e})`) ?? [])]));
  try {
    return new Flow().read(programs, markupParts(markup, at, images));
  } catch {
    // Too deep or too much to follow.
    return null;
  }
}

type MarkupPart = Part | { kind: 'image'; at: number; exprs: Expression[] };

/** The markup as parts: its blocks, the names they give, the snippets it shows and the functions it passes on. */
function markupParts(
  markup: string,
  parse: (text: string, pos?: number) => Expression | null,
  images: ReadonlyMap<number, Expression[]>
): MarkupPart[] {
  const top: MarkupPart[] = [];
  const open: MarkupPart[][] = [top];
  const enter = (part: MarkupPart & { body: Part[] }) => {
    open[open.length - 1].push(part);
    open.push(part.body as MarkupPart[]);
  };
  /** The parameters written between `(` and `)`, or one pattern. */
  const params = (text: string): FunctionNode | null => {
    const fn = parse(`(${text}) => 0`);
    return fn?.type === 'ArrowFunctionExpression' ? fn : null;
  };
  const token = /<SoImage\b|\{\s*(?:([#:@])\s*([a-z]+)\s*|(\/)\s*(?:if|each|key|await|snippet)\s*\})?/g;
  for (let m = token.exec(markup); m; m = token.exec(markup)) {
    const [text, sign, word, closes] = m;
    const here = open[open.length - 1];
    const from = token.lastIndex;
    if (text.startsWith('<')) {
      here.push({ kind: 'image', at: m.index, exprs: images.get(m.index) ?? [] });
    } else if (closes) {
      if (open.length > 1) open.pop();
    } else if (sign === ':') {
      // Another branch has names of its own.
      if (open.length > 1) open.pop();
      enter({ kind: 'block', body: [] });
    } else if (sign === '#' && word === 'each') {
      const list = parse(markup, from);
      // A list in brackets ends before the last of them.
      const as = list && /^[\s)]*\bas\s+/.exec(markup.slice(list.end, list.end + 200));
      // An item, its index and its key (`item, i (item.id)`) read as values separated by a comma, the last one called.
      let item = list && as ? parse(markup, list.end + as[0].length) : null;
      const end = item?.end ?? list?.end ?? from;
      if (item?.type === 'SequenceExpression') item = item.expressions[0];
      if (item?.type === 'CallExpression' && item.callee.type !== 'Super') item = item.callee;
      if (list) enter({ kind: 'each', list, item: (item && params(markup.slice(item.start, item.end))?.params[0]) ?? null, body: [] });
      else enter({ kind: 'block', body: [] });
      token.lastIndex = end;
    } else if (sign === '#' && word === 'snippet') {
      // Its name and parameters read as a call.
      const call = parse(markup, from);
      const name = call?.type === 'CallExpression' && call.callee.type === 'Identifier' ? call.callee : null;
      const node = call && name ? params(markup.slice(markup.indexOf('(', name.end) + 1, call.end - 1)) : null;
      if (name && node) enter({ kind: 'snippet', name: name.name, node, body: [] });
      else enter({ kind: 'block', body: [] });
      token.lastIndex = call?.end ?? from;
    } else if (sign === '#') {
      enter({ kind: 'block', body: [] });
    } else {
      const value = !sign || word === 'render' || word === 'const' ? parse(markup, from) : null;
      if (!value) continue;
      if (word === 'const') {
        if (value.type === 'AssignmentExpression') here.push({ kind: 'const', id: value.left, value: value.right });
      } else if (word === 'render' || markup.slice(value.start, value.end).includes('=>')) {
        // Only a call or a function can pass a value on: most of what markup reads does neither.
        here.push({ kind: 'run', value });
      }
      token.lastIndex = Math.max(value.end, from);
    }
  }
  return top;
}

class Flow {
  /** The objects and functions each piece of code makes: one of each, however often it runs. */
  private made = new Map<unknown, Value>();
  private fields = new Map<string, Field>();
  private scopes = new Map<unknown, Scope>();
  private changed = false;
  private work = 0;

  read(programs: readonly Program[], markup: readonly MarkupPart[]): Map<string, number[]> {
    const root = this.scope(this, null, null);
    for (const p of programs) this.hoist(p.body, root);
    this.hoistParts(markup, root);
    const run = () => {
      for (const p of programs) for (const s of p.body) this.exec(s, root);
      this.parts(markup, root);
    };
    // Each pass can only add to what a name may hold, so this ends; the limit is for code that would take very long.
    for (let i = 0; i < 40; i++) {
      this.changed = false;
      run();
      if (!this.changed) break;
    }
    const reads = new Map<string, number[]>();
    this.shown(markup, root, reads);
    return reads;
  }

  // --- Names ---------------------------------------------------------------

  private scope(key: unknown, parent: Scope | null, fun: Fun | null): Scope {
    let s = this.scopes.get(key);
    if (!s) this.scopes.set(key, (s = { names: new Map(), parent, fun: fun ?? parent?.fun ?? null }));
    return s;
  }

  private declare(name: string, scope: Scope): Values {
    let v = scope.names.get(name);
    if (!v) scope.names.set(name, (v = new Set()));
    return v;
  }

  private find(name: string, scope: Scope): Values | undefined {
    for (let s: Scope | null = scope; s; s = s.parent) {
      const v = s.names.get(name);
      if (v) return v;
    }
    return undefined;
  }

  private declarePattern(p: Pattern, scope: Scope): void {
    if (p.type === 'Identifier') this.declare(p.name, scope);
    else if (p.type === 'AssignmentPattern') this.declarePattern(p.left, scope);
    else if (p.type === 'RestElement') this.declarePattern(p.argument, scope);
    else if (p.type === 'ArrayPattern') for (const e of p.elements) if (e) this.declarePattern(e, scope);
    if (p.type === 'ObjectPattern') for (const e of p.properties) this.declarePattern(e.type === 'Property' ? e.value : e.argument, scope);
  }

  /** The names a block declares, known before any of it runs, its functions with them. */
  private hoist(body: readonly AnyNode[], scope: Scope): void {
    for (const s of body) {
      if (s.type === 'ImportDeclaration') for (const i of s.specifiers) this.declare(i.local.name, scope);
      const d = s.type === 'ExportNamedDeclaration' ? s.declaration : s;
      if (d?.type === 'FunctionDeclaration' && d.id) this.declare(d.id.name, scope).add(this.fun(d, scope));
      if (d?.type !== 'VariableDeclaration') continue;
      for (const v of d.declarations) {
        this.declarePattern(v.id, scope);
        if (v.id.type === 'Identifier' && (v.init?.type === 'ArrowFunctionExpression' || v.init?.type === 'FunctionExpression'))
          this.declare(v.id.name, scope).add(this.fun(v.init, scope));
      }
    }
  }

  private hoistParts(parts: readonly MarkupPart[], scope: Scope): void {
    for (const p of parts) {
      if (p.kind === 'const') this.declarePattern(p.id, scope);
      if (p.kind === 'snippet') this.declare(p.name, scope).add(this.fun(p.node, scope));
    }
  }

  private add(to: Values, values: Iterable<Value>): void {
    for (const v of values)
      if (!to.has(v)) {
        to.add(v);
        this.changed = true;
      }
  }

  private bind(p: Pattern, values: Values, scope: Scope): void {
    switch (p.type) {
      case 'Identifier': {
        const name = this.find(p.name, scope);
        if (name) this.add(name, values);
        return;
      }
      case 'AssignmentPattern':
        this.bind(p.left, union(values, this.eval(p.right, scope)), scope);
        return;
      case 'ObjectPattern':
        for (const e of p.properties) {
          if (e.type === 'RestElement') this.bind(e.argument, values, scope);
          else this.bind(e.value, this.member(values, keyOf(e.key, e.computed)), scope);
        }
        return;
      case 'ArrayPattern':
        for (const e of p.elements)
          if (e) this.bind(e.type === 'RestElement' ? e.argument : e, e.type === 'RestElement' ? values : this.items(values), scope);
        return;
      case 'RestElement':
        this.bind(p.argument, values, scope);
        return;
      case 'MemberExpression': {
        const key = keyOf(p.property, p.computed);
        for (const o of this.eval(p.object, scope)) {
          if (o.kind !== 'made') continue;
          if (key === null) this.add(o.each, values);
          else this.add(this.key(o, key, false), values);
        }
      }
    }
  }

  // --- Values --------------------------------------------------------------

  private field(path: string): Values {
    // A value read ever deeper from itself (`node = node.next`) is no image's.
    if (path.split('.').length > 5 || path.includes('[][]')) return NONE;
    let f = this.fields.get(path);
    if (!f) this.fields.set(path, (f = { kind: 'field', path }));
    return new Set([f]);
  }

  private make(key: unknown): Made {
    let v = this.made.get(key);
    if (!v) this.made.set(key, (v = { kind: 'made', keys: new Map(), from: new Set(), each: new Set(), map: false }));
    return v as Made;
  }

  private fun(node: Pick<FunctionNode, 'params'>, scope: Scope): Fun {
    let f = this.made.get(node) as Fun | undefined;
    if (!f) {
      this.made.set(node, (f = { kind: 'fun', node, scope, returns: new Set() }));
      f.scope = this.scope(node, scope, f);
      for (const p of node.params) this.declarePattern(p, f.scope);
    }
    return f;
  }

  private key(o: Made, name: string, sure: boolean): Values {
    let k = o.keys.get(name);
    if (!k) o.keys.set(name, (k = { values: new Set(), sure }));
    return k.values;
  }

  /** What a field of these values may hold; every field's, when its name isn't known. */
  private member(values: Values, name: string | null, seen = new Set<Value>()): Values {
    if (name === null) return union(this.items(values), ...[...values].flatMap((v) => (v.kind === 'made' ? allKeys(v) : [])));
    const out: Values = new Set();
    for (const v of values) {
      if (seen.has(v)) continue;
      seen.add(v);
      if (v.kind === 'field') for (const f of this.field(v.path ? `${v.path}.${name}` : name)) out.add(f);
      if (v.kind !== 'made') continue;
      const own = v.keys.get(name);
      for (const x of own?.values ?? NONE) out.add(x);
      if (!own?.sure) for (const x of this.member(v.from, name, seen)) out.add(x);
    }
    return out;
  }

  /** The items of these lists: a Map's as pairs when `pairs` (a loop over it), its values otherwise. */
  private items(values: Values, pairs = false): Values {
    const out: Values = new Set();
    for (const v of values) {
      if (v.kind === 'field') for (const f of this.field(`${v.path}[]`)) out.add(f);
      if (v.kind !== 'made') continue;
      if (pairs && v.map) {
        const pair = this.make(v);
        this.add(pair.each, v.each);
        out.add(pair);
      } else for (const x of v.each) out.add(x);
    }
    return out;
  }

  private call(fn: Fun, args: readonly Values[]): Values {
    fn.node.params.forEach((p, i) => {
      if (p.type === 'RestElement') {
        const rest = this.make(p);
        for (const a of args.slice(i)) this.add(rest.each, a);
        this.bind(p.argument, new Set([rest]), fn.scope);
      } else this.bind(p, args[i] ?? NONE, fn.scope);
    });
    return fn.returns;
  }

  private callAll(fns: Values, args: readonly Values[]): Values {
    return union(...[...fns].flatMap((f) => (f.kind === 'fun' ? [this.call(f, args)] : [])));
  }

  private eval(node: Expression | SpreadElement | Super, scope: Scope): Values {
    if (++this.work > WORK) throw new Error('Too much to follow');
    switch (node.type) {
      case 'Identifier':
        // A name nothing declares is taken for a property's own.
        return this.find(node.name, scope) ?? (node.name === 'undefined' ? NONE : this.field(node.name));
      case 'ParenthesizedExpression':
      case 'ChainExpression':
        return this.eval(node.expression, scope);
      case 'SpreadElement':
      case 'AwaitExpression':
        return this.eval(node.argument, scope);
      case 'MemberExpression': {
        const object = this.eval(node.object, scope);
        if (node.property.type === 'PrivateIdentifier') return NONE;
        if (node.computed) this.eval(node.property, scope);
        return this.member(object, keyOf(node.property, node.computed));
      }
      case 'ConditionalExpression':
        this.eval(node.test, scope);
        return union(this.eval(node.consequent, scope), this.eval(node.alternate, scope));
      case 'LogicalExpression': {
        const left = this.eval(node.left, scope);
        const right = this.eval(node.right, scope);
        return node.operator === '&&' ? right : union(left, right);
      }
      case 'BinaryExpression':
        // An address with more added to it is still its picture's.
        return union(node.left.type === 'PrivateIdentifier' ? NONE : this.eval(node.left, scope), this.eval(node.right, scope));
      case 'TemplateLiteral':
        return union(...node.expressions.map((e) => this.eval(e, scope)));
      case 'UnaryExpression':
        this.eval(node.argument, scope);
        return NONE;
      case 'SequenceExpression':
        return node.expressions.map((e) => this.eval(e, scope)).at(-1) ?? NONE;
      case 'AssignmentExpression': {
        const right = this.eval(node.right, scope);
        this.bind(node.left, right, scope);
        return right;
      }
      case 'ArrayExpression': {
        const list = this.make(node);
        for (const e of node.elements)
          if (e) this.add(list.each, e.type === 'SpreadElement' ? this.items(this.eval(e, scope), true) : this.eval(e, scope));
        return new Set([list]);
      }
      case 'ObjectExpression': {
        const object = this.make(node);
        const spread = node.properties.findLastIndex((p) => p.type === 'SpreadElement');
        node.properties.forEach((p, i) => {
          if (p.type === 'SpreadElement') return this.add(object.from, this.eval(p, scope));
          const name = keyOf(p.key, p.computed);
          const values = this.eval(p.value, scope);
          if (name === null) this.add(object.each, values);
          else this.add(this.key(object, name, i > spread), values);
        });
        return new Set([object]);
      }
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
        return new Set([this.runFunction(node, scope)]);
      case 'NewExpression': {
        const args = node.arguments.map((a) => this.eval(a, scope));
        const kind = node.callee.type === 'Identifier' ? node.callee.name : '';
        if (kind !== 'Map' && kind !== 'Set') return NONE;
        const made = this.make(node);
        made.map = kind === 'Map';
        const given = this.items(args[0] ?? NONE, true);
        this.add(made.each, made.map ? this.items(given) : given);
        return new Set([made]);
      }
      case 'CallExpression':
        return this.evalCall(node, scope);
      default:
        return NONE;
    }
  }

  private evalCall(node: Extract<Expression, { type: 'CallExpression' }>, scope: Scope): Values {
    const args = node.arguments.map((a) => this.eval(a, scope));
    const first = args[0] ?? NONE;
    const callee = node.callee.type === 'ChainExpression' ? node.callee.expression : node.callee;
    const free = (e: AnyNode) => (e.type === 'Identifier' && !this.find(e.name, scope) ? e.name : '');
    if (callee.type !== 'MemberExpression') {
      if (free(callee) === '$props') return this.field('');
      const fns = this.eval(callee, scope);
      // A function of another module may give back what it is handed (`thumbnail(image)`), and so do the runes.
      return [...fns].some((f) => f.kind === 'fun') ? this.callAll(fns, args) : union(...args);
    }
    const global = free(callee.object);
    const name = callee.property.type === 'PrivateIdentifier' ? null : keyOf(callee.property, callee.computed);
    if (global === '$derived') return this.callAll(first, []);
    if (global === '$state') return first;
    if (global === 'Object' || global === 'Array') return this.evalStatic(node, name, args);
    const list = this.eval(callee.object, scope);
    const items = this.items(list);
    const made = [...list].filter((v) => v.kind === 'made');
    const own = this.member(new Set(made), name);
    if ([...own].some((f) => f.kind === 'fun')) return this.callAll(own, args);
    if (name === 'reduce' || name === 'reduceRight') {
      const all = union(args[1] ?? items, ...[...first].flatMap((f) => (f.kind === 'fun' ? [f.returns] : [])));
      return union(all, this.callAll(first, [all, items]));
    }
    if (ADDS.has(name ?? '')) {
      const added = union(
        ...(name === 'set' ? args.slice(1) : args.map((a, i) => (node.arguments[i].type === 'SpreadElement' ? this.items(a, true) : a)))
      );
      for (const m of made) this.add(m.each, added);
      return list;
    }
    const given = this.callAll(first, name === 'sort' || name === 'toSorted' ? [items, items] : [items, NONE, list]);
    if (NO_VALUE.has(name ?? '')) return NONE;
    if (SAME_LIST.has(name ?? '')) return list;
    if (ONE_ITEM.has(name ?? '')) return items;
    if (name === 'map' || name === 'flatMap' || name === 'entries') {
      const out = this.make(node);
      if (name === 'entries') out.map = true;
      this.add(out.each, name === 'entries' ? items : name === 'map' ? given : union(given, this.items(given)));
      return new Set([out]);
    }
    return union(list, ...args);
  }

  /** `Array.from`, `Object.values` and the like. */
  private evalStatic(node: AnyNode, name: string | null, args: readonly Values[]): Values {
    if (name === 'isArray' || name === 'keys') return NONE;
    const first = args[0] ?? NONE;
    const out = this.make(node);
    if (name === 'from') this.add(out.each, args[1] ? this.callAll(args[1], [this.items(first, true)]) : this.items(first, true));
    else if (name === 'values' || name === 'entries') {
      out.map = name === 'entries';
      this.add(out.each, this.member(first, null));
    } else if (name === 'assign') for (const a of args) this.add(out.from, a);
    else if (name === 'groupBy') {
      // Each group is a list of the same items, under a name of its own.
      const group = this.make(out);
      this.add(group.each, this.items(first));
      this.callAll(args[1] ?? NONE, [this.items(first)]);
      this.add(out.each, [group]);
    } else return union(...args);
    return new Set([out]);
  }

  // --- Code ----------------------------------------------------------------

  private runFunction(node: FunctionNode, scope: Scope): Fun {
    const f = this.fun(node, scope);
    for (const p of node.params) this.bind(p, NONE, f.scope);
    if (node.body.type === 'BlockStatement') this.block(node.body.body, f.scope);
    else this.add(f.returns, this.eval(node.body, f.scope));
    return f;
  }

  private block(body: readonly AnyNode[], scope: Scope): void {
    this.hoist(body, scope);
    for (const s of body) this.exec(s, scope);
  }

  private exec(node: AnyNode | null | undefined, scope: Scope): void {
    if (!node) return;
    switch (node.type) {
      case 'ExportNamedDeclaration':
        return this.exec(node.declaration, scope);
      case 'VariableDeclaration':
        for (const d of node.declarations) this.bind(d.id, d.init ? this.eval(d.init, scope) : NONE, scope);
        return;
      case 'FunctionDeclaration':
        this.runFunction(node as FunctionNode, scope);
        return;
      case 'ExpressionStatement':
        this.eval(node.expression, scope);
        return;
      case 'ReturnStatement':
        if (node.argument && scope.fun) this.add(scope.fun.returns, this.eval(node.argument, scope));
        return;
      case 'BlockStatement':
        return this.block(node.body, this.scope(node, scope, null));
      case 'IfStatement':
        this.eval(node.test, scope);
        this.exec(node.consequent, scope);
        return this.exec(node.alternate, scope);
      case 'WhileStatement':
      case 'DoWhileStatement':
        this.eval(node.test, scope);
        return this.exec(node.body, scope);
      case 'ForStatement': {
        const inner = this.scope(node, scope, null);
        if (node.init?.type === 'VariableDeclaration') this.block([node.init], inner);
        else if (node.init) this.eval(node.init, inner);
        if (node.test) this.eval(node.test, inner);
        if (node.update) this.eval(node.update, inner);
        return this.exec(node.body, inner);
      }
      case 'ForOfStatement':
      case 'ForInStatement': {
        const inner = this.scope(node, scope, null);
        const over = this.eval(node.right, scope);
        if (node.left.type === 'VariableDeclaration') this.hoist([node.left], inner);
        const item = node.left.type === 'VariableDeclaration' ? node.left.declarations[0].id : node.left;
        this.bind(item, node.type === 'ForOfStatement' ? this.items(over, true) : NONE, inner);
        return this.exec(node.body, inner);
      }
      case 'SwitchStatement': {
        this.eval(node.discriminant, scope);
        const inner = this.scope(node, scope, null);
        return this.block(
          node.cases.flatMap((c) => c.consequent),
          inner
        );
      }
      case 'TryStatement':
        this.exec(node.block, scope);
        this.exec(node.handler?.body, scope);
        return this.exec(node.finalizer, scope);
      case 'LabeledStatement':
        return this.exec(node.body, scope);
      default:
        // Any other statement shows no image of its own.
        return;
    }
  }

  // --- Markup --------------------------------------------------------------

  /** The scope a block's inside has. */
  private inside(part: Extract<MarkupPart, { body: Part[] }>, scope: Scope): Scope {
    return part.kind === 'snippet' ? this.fun(part.node, scope).scope : this.scope(part, scope, null);
  }

  private parts(parts: readonly MarkupPart[], scope: Scope): void {
    for (const p of parts) {
      if (p.kind === 'const') this.bind(p.id, this.eval(p.value, scope), scope);
      else if (p.kind === 'run') this.eval(p.value, scope);
      else if (p.kind === 'image') for (const e of p.exprs) this.eval(e, scope);
      if (!('body' in p)) continue;
      const inner = this.inside(p, scope);
      if (p.kind === 'each') {
        const list = this.eval(p.list, scope);
        if (p.item) {
          this.declarePattern(p.item, inner);
          this.bind(p.item, this.items(list, true), inner);
        }
      }
      this.hoistParts(p.body, inner);
      this.parts(p.body, inner);
    }
  }

  private shown(parts: readonly MarkupPart[], scope: Scope, reads: Map<string, number[]>): void {
    for (const p of parts) {
      if (p.kind === 'image')
        // An image is the picture its `src` is: its own, or a copy's (`{ ...image, alt: '' }`).
        for (const src of this.member(union(...p.exprs.map((e) => this.eval(e, scope))), 'src')) {
          if (src.kind !== 'field' || !src.path.endsWith('.src')) continue;
          const path = src.path.slice(0, -'.src'.length).replaceAll('[]', '');
          const all = reads.get(path) ?? reads.set(path, []).get(path)!;
          if (!all.includes(p.at)) all.push(p.at);
        }
      if ('body' in p) this.shown(p.body, this.inside(p, scope), reads);
    }
  }
}

const union = (...all: Values[]): Values => (all.length === 1 ? all[0] : new Set(all.flatMap((v) => [...v])));
const allKeys = (o: Made): Values[] => [...o.keys.values()].map((k) => k.values);

/** The name a field is read or written by; null for one worked out as the code runs, an item's number included. */
function keyOf(key: Expression | { type: 'PrivateIdentifier' }, computed: boolean): string | null {
  if (key.type === 'Identifier' && !computed) return key.name;
  return key.type === 'Literal' && typeof key.value === 'string' ? key.value : null;
}
