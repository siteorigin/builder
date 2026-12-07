/**
 * The environment variables an endpoint's own code reads, from its parsed program (ESTree, with TypeScript's nodes), for
 * the app's question before the assistant saves it (#2179). It follows `$app/env/private`, `$env/static/private`,
 * `$env/dynamic/private` and `process.env` through any name they are given: named and namespace imports, re-exports,
 * `await import(…)`, member reads, destructuring and local aliases. A use that reaches variables without spelling their
 * names out sets `unnamed`. Names are matched without scopes, so a doubtful use is reported rather than missed. It reads
 * this one file: what a module it imports reads is not seen, nor what code reaches another way (a string it evaluates,
 * Node's own module loaders, the .env file itself). The author is shown the code with the question.
 */

export interface EndpointReads {
  /** The variables it reads by name, sorted. */
  names: string[];
  /** Whether it may also read variables whose names are not in its code (a computed key, the whole object handed on). */
  unnamed: boolean;
}

/**
 * What a value holds: `vars`, an object whose keys are the variables (`process.env`, `$app/env/private` as a namespace);
 * `dynamic`, `$env/dynamic/private` as a namespace, whose `env` is one; `process`, Node's (or its module), whose `env`
 * is one; `global`, the global object, whose `process` is that.
 */
type Holds = 'vars' | 'dynamic' | 'process' | 'global';

/** The names that hold something before the code gives any of its own. */
const GLOBALS: Array<[string, Holds]> = [
  ['process', 'process'],
  ['global', 'global'],
  ['globalThis', 'global']
];

type Node = { type: string; [key: string]: unknown };

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';
const node = (v: unknown): Node | null => (isNode(v) ? v : null);
const list = (v: unknown): Node[] => (Array.isArray(v) ? v.filter(isNode) : []);

function moduleHolds(specifier: string): Holds | null {
  if (specifier === '$app/env/private' || specifier === '$env/static/private') return 'vars';
  if (specifier === '$env/dynamic/private') return 'dynamic';
  if (specifier === 'process' || specifier === 'node:process') return 'process';
  return null;
}

/** A string the code spells out: a literal, or a template with nothing put into it. */
function spelled(n: Node | null): string | null {
  if (n?.type === 'Literal') return typeof n.value === 'string' ? n.value : null;
  if (n?.type === 'TemplateLiteral' && list(n.expressions).length === 0)
    return (list(n.quasis)[0]?.value as { cooked?: string } | undefined)?.cooked ?? null;
  return null;
}

/** The key a member read or an object property names, or null when it is worked out as the code runs. */
function keyOf(key: Node | null, computed: boolean): string | null {
  if (!computed && key?.type === 'Identifier') return key.name as string;
  return spelled(key);
}

/** An import or export specifier's name, which may be written as a string. */
const specifierName = (n: unknown): string => {
  const at = node(n);
  return String(at?.name ?? at?.value ?? '');
};

/** Whether a module worked out as the code runs starts as a path, so it can be none of the modules above. */
function startsAsPath(n: Node | null): boolean {
  let at = n;
  while (at?.type === 'BinaryExpression' && at.operator === '+') at = node(at.left);
  const start = at?.type === 'TemplateLiteral' ? (list(at.quasis)[0]?.value as { cooked?: string } | undefined)?.cooked : spelled(at);
  return !!start && (start.startsWith('./') || start.startsWith('../') || start.startsWith('/'));
}

/** Expressions that give their inner expression's value. */
const WRAPPERS = new Set([
  'ChainExpression',
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression'
]);
/** Keys that hold types, which read nothing. */
const TYPE_KEYS = new Set([
  'typeAnnotation',
  'returnType',
  'typeParameters',
  'typeArguments',
  'superTypeParameters',
  'superTypeArguments',
  'implements'
]);

export function variablesRead(program: unknown): EndpointReads {
  const names = new Set<string>();
  let unnamed = false;
  const parents = new Map<Node, Node>();
  /** Each name's reads in the code, followed once for each thing the name comes to hold. */
  const reads = new Map<string, Node[]>();
  const held = new Map<string, Set<Holds>>();
  const queue: Array<[string, Holds]> = [];
  /** Names the file exports: one that holds variables hands them on to whoever imports it. */
  const handedOn = new Set<string>();

  const hold = (name: string, holds: Holds) => {
    const at = held.get(name) ?? new Set<Holds>();
    if (at.has(holds)) return;
    held.set(name, at.add(holds));
    queue.push([name, holds]);
  };

  /** A use of a value holding `holds` whose names cannot be told. The global object has too many other uses to say so. */
  const doubt = (holds: Holds) => {
    if (holds !== 'global') unnamed = true;
  };

  /** The value of `key` read from a value holding `holds`: a variable's name noted, or what the read itself holds. */
  const member = (holds: Holds, key: string | null): Holds | null => {
    if (key === null) doubt(holds);
    else if (holds === 'vars') names.add(key);
    else if (holds === 'global') return key === 'process' ? 'process' : null;
    else if (key === 'env') return 'vars';
    else if (key === 'default' && holds === 'process') return 'process';
    return null;
  };

  /** A value holding `holds`, put into `target`: a name that then holds it too, or keys taken out of it. */
  const bind = (target: Node | null, holds: Holds): void => {
    if (target?.type === 'Identifier') hold(target.name as string, holds);
    else if (target?.type === 'AssignmentPattern') bind(node(target.left), holds);
    else if (target?.type === 'ObjectPattern') {
      for (const p of list(target.properties)) {
        if (p.type === 'RestElement') {
          doubt(holds);
          continue;
        }
        const inner = member(holds, keyOf(node(p.key), !!p.computed));
        if (inner) bind(node(p.value), inner);
      }
    } else doubt(holds);
  };

  /** An expression holding `holds`, as the expressions around it use it. */
  const use = (expression: Node, holds: Holds): void => {
    let at = expression;
    let what = holds;
    for (let parent = parents.get(at); parent; at = parent, parent = parents.get(at)) {
      if (WRAPPERS.has(parent.type)) continue;
      if (parent.type === 'MemberExpression' && parent.object === at) {
        const inner = member(what, keyOf(node(parent.property), !!parent.computed));
        if (!inner) return;
        what = inner;
      } else if (parent.type === 'AssignmentExpression' && parent.right === at) {
        // The assignment gives the value too: `(vars = process.env).A`.
        bind(node(parent.left), what);
      } else {
        if (parent.type === 'VariableDeclarator' && parent.init === at) bind(node(parent.id), what);
        else if (parent.type === 'AssignmentPattern' && parent.right === at) bind(node(parent.left), what);
        else if (parent.type === 'ExpressionStatement' || (parent.type === 'UnaryExpression' && parent.operator === 'typeof')) return;
        else if (!(parent.type === 'CallExpression' && parent.callee === at)) doubt(what);
        return;
      }
    }
  };

  /** Whether `n`, a child of `parent` at `key`, names something rather than reading it. */
  const isName = (n: Node, parent: Node, key: string): boolean => {
    if (parent.type === 'MemberExpression') return key === 'property' && !parent.computed;
    if (parent.type === 'Property') {
      if (key === 'key') return !parent.computed;
      return parents.get(parent)?.type === 'ObjectPattern';
    }
    if (key === 'key') return !parent.computed;
    if (key === 'id' || key === 'params' || key === 'label' || key === 'param') return true;
    if (key === 'left' && (parent.type === 'AssignmentExpression' || parent.type === 'AssignmentPattern')) return true;
    return parent.type === 'ArrayPattern' || (parent.type === 'RestElement' && n === parent.argument);
  };

  const imported = (n: Node) => {
    const holds = moduleHolds(String(node(n.source)?.value));
    if (!holds || n.importKind === 'type') return;
    for (const s of list(n.specifiers)) {
      if (s.importKind === 'type') continue;
      const local = node(s.local)?.name as string;
      if (s.type === 'ImportNamespaceSpecifier') hold(local, holds);
      else if (s.type === 'ImportDefaultSpecifier') {
        if (holds === 'process') hold(local, holds);
      } else {
        const name = specifierName(s.imported);
        if (name === 'default' && holds !== 'process') continue;
        const inner = member(holds, name);
        if (inner) hold(local, inner);
      }
    }
  };

  const exported = (n: Node) => {
    if (n.exportKind === 'type') return;
    const source = node(n.source);
    const from = source ? moduleHolds(String(source.value)) : null;
    if (n.type === 'ExportAllDeclaration') {
      if (from) unnamed = true;
      return;
    }
    for (const s of list(n.specifiers)) {
      if (s.exportKind === 'type') continue;
      const name = specifierName(s.local);
      if (!source) handedOn.add(name);
      // All of a module handed on, unless it is one variable by name.
      else if (from && (member(from, name) || name === 'default')) unnamed = true;
    }
    for (const d of list(node(n.declaration)?.declarations)) {
      const id = node(d.id);
      if (id?.type === 'Identifier') handedOn.add(id.name as string);
    }
  };

  const dynamicImport = (n: Node) => {
    const source = node(n.source);
    const specifier = spelled(source);
    if (specifier === null) {
      // A module worked out as the code runs could be any of these.
      if (!startsAsPath(source)) unnamed = true;
      return;
    }
    const holds = moduleHolds(specifier);
    if (!holds) return;
    const awaited = parents.get(n);
    if (awaited?.type === 'AwaitExpression') use(awaited, holds);
    else unnamed = true;
  };

  for (const [name, holds] of GLOBALS) hold(name, holds);

  // One pass over the program, kept on a stack of its own: a long chain of reads is as deep as it is long. Dynamic
  // imports wait for it, so everything around each has its parent.
  const dynamic: Node[] = [];
  const pending: Node[] = isNode(program) ? [program] : [];
  for (let n = pending.pop(); n; n = pending.pop()) {
    if (n.type === 'TSTypeAliasDeclaration' || n.type === 'TSInterfaceDeclaration' || n.type === 'ImportDeclaration') {
      if (n.type === 'ImportDeclaration') imported(n);
      continue;
    }
    if (n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') {
      exported(n);
      const declaration = node(n.declaration);
      if (declaration && n.exportKind !== 'type') {
        parents.set(declaration, n);
        pending.push(declaration);
      }
      continue;
    }
    if (n.type === 'Identifier') {
      const name = n.name as string;
      const at = reads.get(name);
      if (at) at.push(n);
      else reads.set(name, [n]);
      continue;
    }
    if (n.type === 'ImportExpression') dynamic.push(n);
    for (const [key, value] of Object.entries(n)) {
      if (TYPE_KEYS.has(key)) continue;
      for (const child of Array.isArray(value) ? value : [value]) {
        if (!isNode(child)) continue;
        parents.set(child, n);
        if (child.type === 'Identifier' && isName(child, n, key)) continue;
        pending.push(child);
      }
    }
  }
  dynamic.forEach(dynamicImport);
  // The queue grows as names are followed: each takes its turn once.
  for (let i = 0; i < queue.length; i++) {
    const [name, holds] = queue[i];
    for (const at of reads.get(name) ?? []) use(at, holds);
  }
  // What the code gave a name, one of the globals' own names included, not what that global holds from the start.
  for (const name of handedOn)
    if ([...(held.get(name) ?? [])].some((holds) => !GLOBALS.some(([g, own]) => g === name && own === holds))) unnamed = true;
  return { names: [...names].sort(), unnamed };
}
