/**
 * The environment variables an endpoint's own code reads, from its parsed program (ESTree, with TypeScript's nodes), for
 * the app's question before the assistant saves it (#2179). It follows `$app/env/private`, `$env/static/private`,
 * `$env/dynamic/private` and `process.env` through any name they are given: named and namespace imports, re-exports,
 * `await import(…)`, member reads, destructuring and local aliases. A use that reaches variables without spelling their
 * names out sets `unnamed`. Names are matched without scopes, so a doubtful use is reported rather than missed. It reads
 * this one file: what a module it imports reads is not seen.
 */

export interface EndpointReads {
  /** The variables it reads by name, sorted. */
  names: string[];
  /** Whether it may also read variables whose names are not in its code (a computed key, the whole object handed on). */
  unnamed: boolean;
}

/**
 * What a value holds: `vars`, an object whose keys are the variables (`process.env`, `$app/env/private` as a namespace);
 * `dynamic`, `$env/dynamic/private` as a namespace, whose `env` is one; `process`, Node's, whose `env` is one.
 */
type Holds = 'vars' | 'dynamic' | 'process';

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
  if (n?.type === 'TemplateLiteral' && list(n.expressions).length === 0) return (list(n.quasis)[0]?.value as { cooked?: string } | undefined)?.cooked ?? null;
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

/** Expressions that give their inner expression's value. */
const WRAPPERS = new Set(['ChainExpression', 'ParenthesizedExpression', 'TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'TSInstantiationExpression']);
/** Keys that hold types, which read nothing. */
const TYPE_KEYS = new Set(['typeAnnotation', 'returnType', 'typeParameters', 'typeArguments', 'superTypeParameters', 'superTypeArguments', 'implements']);

export function variablesRead(program: unknown): EndpointReads {
  const names = new Set<string>();
  let unnamed = false;
  // The names that hold variables. `process` is Node's from the start; the rest are what the code imports or assigns.
  const held = new Map<string, Set<Holds>>([['process', new Set<Holds>(['process'])]]);
  let grew = true;

  const hold = (name: string, holds: Holds) => {
    const at = held.get(name) ?? new Set<Holds>();
    if (at.has(holds)) return;
    held.set(name, at.add(holds));
    grew = true;
  };

  /** The value of `key` read from a value holding `holds`: a variable's name noted, or what the read itself holds. */
  const member = (holds: Holds, key: string | null): Holds | null => {
    if (key === null) {
      unnamed = true;
      return null;
    }
    if (holds === 'vars') {
      if (key !== 'default') names.add(key);
      return null;
    }
    return key === 'env' ? 'vars' : null;
  };

  /** A value holding `holds`, put into `target`: a name that then holds it too, or keys taken out of it. */
  const bind = (target: Node | null, holds: Holds): void => {
    if (target?.type === 'Identifier') hold(target.name as string, holds);
    else if (target?.type === 'AssignmentPattern') bind(node(target.left), holds);
    else if (target?.type === 'ObjectPattern') {
      for (const p of list(target.properties)) {
        if (p.type === 'RestElement') {
          unnamed = true;
          continue;
        }
        const inner = member(holds, keyOf(node(p.key), !!p.computed));
        if (inner) bind(node(p.value), inner);
      }
    } else unnamed = true;
  };

  /** An expression holding `holds`, as `above` (its ancestors, nearest last) use it. */
  const use = (expression: Node, holds: Holds, above: Node[]): void => {
    let at = expression;
    let i = above.length - 1;
    while (i >= 0 && WRAPPERS.has(above[i].type)) at = above[i--];
    const parent = above[i];
    if (!parent) return;
    if (parent.type === 'MemberExpression' && parent.object === at) {
      const inner = member(holds, keyOf(node(parent.property), !!parent.computed));
      if (inner) use(parent, inner, above.slice(0, i));
    } else if (parent.type === 'VariableDeclarator' && parent.init === at) bind(node(parent.id), holds);
    else if ((parent.type === 'AssignmentExpression' || parent.type === 'AssignmentPattern') && parent.right === at) bind(node(parent.left), holds);
    else if (parent.type === 'ExpressionStatement' || (parent.type === 'UnaryExpression' && parent.operator === 'typeof')) return;
    else if (parent.type === 'CallExpression' && parent.callee === at) return;
    else unnamed = true;
  };

  /** Whether `n`, a child of `parent` at `key`, names something rather than reading it. */
  const isName = (n: Node, parent: Node, key: string, above: Node[]): boolean => {
    if (parent.type === 'MemberExpression') return key === 'property' && !parent.computed;
    if (parent.type === 'Property') {
      if (key === 'key') return !parent.computed;
      return above[above.length - 2]?.type === 'ObjectPattern';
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
        if (name === 'default' && holds === 'process') hold(local, holds);
        else {
          const inner = member(holds, name);
          if (inner) hold(local, inner);
        }
      }
    }
  };

  const exported = (n: Node, above: Node[]) => {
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
      // Handed on to whoever imports it: all of it, unless it is one variable by name.
      if (!source) {
        if (held.has(name) && name !== 'process') unnamed = true;
      } else if (from && (member(from, name) || name === 'default')) unnamed = true;
    }
    const declaration = node(n.declaration);
    if (declaration) walk(declaration, [...above, n]);
  };

  const walk = (n: Node, above: Node[]): void => {
    if (n.type === 'ImportDeclaration') return imported(n);
    if (n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') return exported(n, above);
    if (n.type === 'TSTypeAliasDeclaration' || n.type === 'TSInterfaceDeclaration') return;
    const parent = above[above.length - 1];
    if (n.type === 'Identifier') {
      for (const holds of held.get(n.name as string) ?? []) use(n, holds, above);
      return;
    }
    if (n.type === 'MemberExpression' && node(n.object)?.name === 'globalThis' && keyOf(node(n.property), !!n.computed) === 'process') use(n, 'process', above);
    if (n.type === 'ImportExpression') {
      const specifier = spelled(node(n.source));
      const holds = specifier === null ? null : moduleHolds(specifier);
      // A module worked out as the code runs could be any of these.
      if (specifier === null) unnamed = true;
      else if (holds) {
        if (parent?.type === 'AwaitExpression') use(parent, holds, above.slice(0, -1));
        else unnamed = true;
      }
    }
    for (const [key, value] of Object.entries(n)) {
      if (TYPE_KEYS.has(key)) continue;
      for (const child of Array.isArray(value) ? value : [value]) {
        if (!isNode(child)) continue;
        const path = [...above, n];
        if (child.type === 'Identifier' && isName(child, n, key, path)) continue;
        walk(child, path);
      }
    }
  };

  // Again while another name has come to hold variables: it may be used above where it is given them.
  const root = node(program);
  while (root && grew) {
    grew = false;
    walk(root, []);
  }
  return { names: [...names].sort(), unnamed };
}
