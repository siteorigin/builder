/**
 * What a bundled theme's code section marks for typing over (`data-so-text`) and under what conditions its markup shows
 * it, read from the parsed Svelte source, for the check that Find and Replace and Project health read another bundled
 * theme's sections as its markup shows them (src/generator/checks.ts markedText and bundledButtons, #3808).
 *
 * The checks read a marked path as shown whenever it has words, but for the conditions the release declares
 * (`shownWhen`). So for every marker, the conditions the markup tests around it that a declaration can say (a value
 * tested with `has()`, with or without `!`, and a variant compared with an option) must be declared exactly: each place
 * the markup shows the text is one set of conditions, and the sets are its alternatives. Text shown somewhere with none
 * of them declares nothing. A condition that only follows from the text having words (`has(heading)` around the heading,
 * the list around an item's field, an `||` with either among its parts) needs no declaration.
 *
 * A marked label beside a link of its own (labelKeyFor) is read as a button's: hidden while its link goes nowhere, and
 * reported by Project health when it has words and the markup renders it anyway. So each such marker must be on the
 * runtime's `<SoLink>`, shown as a button, with the placement's own link property as its destination; it may show only
 * under conditions a declaration can say, and must declare every part it sits in, which hide it with them. A button's
 * marked words must be the label beside the link it shows, and no two links may name the same label.
 */
import { parse } from 'svelte/compiler';
import type { ComponentDefinition, ProjectState, TextShownWhen } from '@shared/types';
import { shippedCode } from '@generator/checks';
import { labelKeyFor } from '@shared/component-props';

type AstNode = { type: string; start: number; end: number; [key: string]: unknown };

/** One `&&` part of a condition the markup tests: a value tested with `has()`, the options of a variant it allows, or anything else. */
type Atom = { kind: 'has'; path: string; negated: boolean } | { kind: 'variant'; axis: string; options: Set<string> } | { kind: 'other'; text: string; node: AstNode; negated: boolean; scope: Scope };

/** The names the markup has bound where it is: a list's item (an item of `each`'s list, or of a list read some other way, null), or an `{@const}`. */
type Scope = Map<string, { item: string | null } | { expression: AstNode }>;

/** One place the markup marks text: its path, the tag it is on, the conditions around it, and the parts (`so_o?.part`) it sits in, its own last. */
interface Marker {
  path: string;
  tag: AstNode;
  atoms: Atom[];
  parts: string[];
  scope: Scope;
}

/** The appearances the checks read as a button (BUTTONS in src/generator/checks.ts). */
const BUTTON = new Set(['primary', 'secondary', 'text', 'light']);

const isNode = (v: unknown): v is AstNode => !!v && typeof v === 'object' && typeof (v as AstNode).type === 'string';
const unchain = (e: AstNode | undefined): AstNode | undefined => (e?.type === 'ChainExpression' ? (e.expression as AstNode) : e);

/** Every node under `value`, depth first. */
function* nodesIn(value: unknown): Generator<AstNode> {
  if (Array.isArray(value)) for (const v of value) yield* nodesIn(v);
  else if (isNode(value)) {
    yield value;
    for (const [k, v] of Object.entries(value)) if (!['metadata', 'loc', 'name_loc'].includes(k) && v && typeof v === 'object') yield* nodesIn(v);
  }
}

const attribute = (tag: AstNode, name: string) => (tag.attributes as AstNode[]).find((x) => x.type === 'Attribute' && x.name === name);

/** An attribute's expression (`name={…}`, or the shorthand `{name}`), if it is one. */
function attributeExpression(tag: AstNode, name: string): AstNode | undefined {
  const v = attribute(tag, name)?.value as unknown;
  const tagged = Array.isArray(v) ? (v.length === 1 ? v[0] : undefined) : v;
  return isNode(tagged) && tagged.type === 'ExpressionTag' ? (tagged.expression as AstNode) : undefined;
}

/** A string a node is written as: a literal, or a template with nothing in it. */
function literal(e: AstNode | undefined): string | undefined {
  if (e?.type === 'Literal' && typeof e.value === 'string') return e.value;
  if (e?.type === 'TemplateLiteral' && !(e.expressions as unknown[]).length) return String(((e.quasis as AstNode[])[0].value as { cooked: string }).cooked);
  return undefined;
}

/** The marked path a tag carries, `so_text?.('path')`, as the checks read it (CODE_TEXT_MARKER). */
function markedPath(tag: AstNode): string | undefined {
  const e = unchain(attributeExpression(tag, 'data-so-text'));
  return e?.type === 'CallExpression' ? literal((e.arguments as AstNode[])[0]) : undefined;
}

/** The parts a tag's class names, `so_o?.part` or `so_o.part`, however the class is written. */
const classParts = (tag: AstNode) =>
  [...nodesIn(attribute(tag, 'class')?.value)].filter((n) => n.type === 'MemberExpression' && (n.object as AstNode).type === 'Identifier' && (n.object as AstNode).name === 'so_o' && !n.computed).map((n) => String((n.property as AstNode).name));

/** The parsed source's view of a definition's code. */
function readSource(def: ComponentDefinition) {
  const source = def.source!;
  const ast = parse(source, { modern: true }) as unknown as { fragment: AstNode; instance?: { content: AstNode } };
  const script = ast.instance?.content;
  const derived = new Map<string, AstNode>();
  /** Each $props() name, to the local name it is read as. */
  const props = new Map<string, string>();
  const assigned = new Set<string>();
  for (const n of nodesIn(script)) {
    if (n.type === 'VariableDeclarator' && (n.id as AstNode).type === 'Identifier') {
      const init = n.init as AstNode | null;
      if (init?.type === 'CallExpression' && (init.callee as AstNode).type === 'Identifier' && (init.callee as AstNode).name === '$derived') derived.set(String((n.id as AstNode).name), (init.arguments as AstNode[])[0]);
      assigned.add(String((n.id as AstNode).name));
    }
    if (n.type === 'VariableDeclarator' && (n.id as AstNode).type === 'ObjectPattern' && (n.init as AstNode | null)?.type === 'CallExpression' && ((n.init as AstNode).callee as AstNode).name === '$props') {
      for (const p of (n.id as AstNode).properties as AstNode[]) {
        if (p.type !== 'Property' || (p.key as AstNode).type !== 'Identifier') continue;
        const value = p.value as AstNode;
        const local = value.type === 'AssignmentPattern' ? (value.left as AstNode) : value;
        if (local.type === 'Identifier') props.set(String((p.key as AstNode).name), String(local.name));
      }
    }
    if (n.type === 'AssignmentExpression' && (n.left as AstNode).type === 'Identifier') assigned.add(String((n.left as AstNode).name));
    if (n.type === 'UpdateExpression' && (n.argument as AstNode).type === 'Identifier') assigned.add(String((n.argument as AstNode).name));
  }
  const text = (n: AstNode) => source.slice(n.start, n.end);
  /** The variant axis a name in the code is the option of: the axis whose `prop` it is. */
  const axisOf = (name: string) => Object.entries(def.variantAxes ?? {}).find(([, a]) => a.prop === name)?.[0];
  /** A value tested, as a property path: an item's field by its list's name (`item.title` in `{#each items as item}` is `items.title`). */
  const pathOf = (e: AstNode, scope: Scope): string => {
    const t = text(e).replace(/\?\./g, '.');
    const [head, ...rest] = t.split('.');
    const bound = scope.get(head);
    if (bound && 'item' in bound) return bound.item ? [bound.item, ...rest].join('.') : `(item of another list).${rest.join('.')}`;
    return props.get(head) === head || !props.size ? t : `(not a property) ${t}`;
  };
  /** What a name stands for where it is read: an `{@const}` or a list's item there, else the script's `$derived`. */
  const resolve = (name: string, scope: Scope, seen: Set<string>): { expression: AstNode; scope: Scope } | undefined => {
    if (seen.has(name)) return undefined;
    const bound = scope.get(name);
    if (bound) return 'expression' in bound ? { expression: bound.expression, scope } : undefined;
    return derived.has(name) ? { expression: derived.get(name)!, scope: new Map() } : undefined;
  };
  /** The `&&` parts of a condition, each reduced to an atom where it can be, a name read as what it stands for. */
  const atomsOf = (e: AstNode, negated: boolean, scope: Scope, seen = new Set<string>()): Atom[] => {
    if (e.type === 'LogicalExpression' && e.operator === (negated ? '||' : '&&')) return [...atomsOf(e.left as AstNode, negated, scope, seen), ...atomsOf(e.right as AstNode, negated, scope, seen)];
    if (e.type === 'UnaryExpression' && e.operator === '!') return atomsOf(e.argument as AstNode, !negated, scope, seen);
    if (e.type === 'Identifier') {
      const r = resolve(String(e.name), scope, seen);
      if (r) return atomsOf(r.expression, negated, r.scope, new Set(seen).add(String(e.name)));
    }
    const call = unchain(e);
    if (call?.type === 'CallExpression' && (call.callee as AstNode).type === 'Identifier' && (call.callee as AstNode).name === 'has' && (call.arguments as AstNode[]).length === 1) {
      // A value no declaration can name (another list's item, a value worked out in the code) is a condition like any other.
      const path = pathOf((call.arguments as AstNode[])[0], scope);
      if (!path.includes('(')) return [{ kind: 'has', path, negated }];
    }
    if (e.type === 'BinaryExpression' && ['===', '!==', '==', '!='].includes(String(e.operator))) {
      const [named, other] = (e.left as AstNode).type === 'Identifier' ? [e.left as AstNode, e.right as AstNode] : [e.right as AstNode, e.left as AstNode];
      const axis = named.type === 'Identifier' && !scope.has(String(named.name)) ? axisOf(String(named.name)) : undefined;
      const option = literal(other);
      if (axis && option !== undefined) {
        const all = Object.keys(def.variantAxes![axis].options);
        const equal = String(e.operator).startsWith('=') !== negated;
        return [{ kind: 'variant', axis, options: new Set(all.filter((o) => (o === option) === equal)) }];
      }
    }
    return [{ kind: 'other', text: (negated ? '!' : '') + text(e), node: e, negated, scope }];
  };
  /** The disjuncts of an `||` chain, through what names stand for. */
  const disjuncts = (e: AstNode, scope: Scope, seen = new Set<string>()): Array<{ node: AstNode; scope: Scope }> => {
    if (e.type === 'LogicalExpression' && e.operator === '||') return [...disjuncts(e.left as AstNode, scope, seen), ...disjuncts(e.right as AstNode, scope, seen)];
    if (e.type === 'Identifier') {
      const r = resolve(String(e.name), scope, seen);
      if (r) return disjuncts(r.expression, r.scope, new Set(seen).add(String(e.name)));
    }
    return [{ node: e, scope }];
  };

  const markers: Marker[] = [];
  const walk = (value: unknown, conditions: Atom[], parts: string[], scope: Scope): void => {
    if (Array.isArray(value)) return value.forEach((v) => walk(v, conditions, parts, scope));
    if (!isNode(value)) return;
    if (value.type === 'Fragment') {
      // An `{@const}` holds through the whole block it is in.
      const consts = (value.nodes as AstNode[]).filter((n) => n.type === 'ConstTag');
      let inner = scope;
      if (consts.length) {
        inner = new Map(scope);
        for (const c of consts) for (const d of ((c.declaration as AstNode).declarations as AstNode[]) ?? []) if ((d.id as AstNode).type === 'Identifier' && d.init) inner.set(String((d.id as AstNode).name), { expression: d.init as AstNode });
      }
      return walk(value.nodes, conditions, parts, inner);
    }
    if (value.type === 'IfBlock') {
      const test = value.test as AstNode;
      walk(value.consequent, [...conditions, ...atomsOf(test, false, scope)], parts, scope);
      walk(value.alternate, [...conditions, ...atomsOf(test, true, scope)], parts, scope);
      return;
    }
    if (value.type === 'EachBlock') {
      // A list read as it is (or as nothing when it is not set) repeats its own items; any other list's are not its.
      const expression = value.expression as AstNode;
      const nothing = expression.type === 'LogicalExpression' && expression.operator === '??' && (expression.right as AstNode).type === 'ArrayExpression' && !((expression.right as AstNode).elements as unknown[]).length;
      const list = nothing ? (expression.left as AstNode) : expression;
      const listPath = list.type === 'Identifier' ? pathOf(list, scope) : undefined;
      const inner = new Map(scope);
      for (const name of [...nodesIn(value.context)].filter((n) => n.type === 'Identifier').map((n) => String(n.name))) inner.set(name, { item: null });
      if (listPath && !listPath.includes(' ') && (value.context as AstNode | null)?.type === 'Identifier') inner.set(String((value.context as AstNode).name), { item: listPath });
      if (typeof value.index === 'string') inner.set(value.index, { item: null });
      walk(value.body, conditions, parts, inner);
      walk(value.fallback, conditions, parts, scope);
      return;
    }
    let inside = parts;
    if (['RegularElement', 'Component', 'SvelteElement'].includes(value.type)) {
      inside = [...parts, ...classParts(value)];
      const path = markedPath(value);
      if (path) markers.push({ path, tag: value, atoms: conditions, parts: inside, scope });
    }
    for (const [k, v] of Object.entries(value)) if (!['metadata', 'loc', 'name_loc', 'attributes'].includes(k) && v && typeof v === 'object') walk(v, conditions, inside, scope);
  };
  walk(ast.fragment, [], [], new Map());
  return { markers, props, assigned, disjuncts, text, pathOf, resolve };
}

/** A set of conditions as it can be compared: what must show, what must not, and each variant's options. */
const conditionKey = (w: { has?: Iterable<string>; lacks?: Iterable<string>; variant?: Record<string, Iterable<string>> }) =>
  JSON.stringify([[...(w.has ?? [])].sort(), [...(w.lacks ?? [])].sort(), Object.entries(w.variant ?? {}).map(([axis, o]) => [axis, [...o].sort()]).sort()]);

/**
 * The problems with what a bundled theme's code section marks and declares, read against its source: a declaration
 * the markup does not bear out, a condition it leaves out, and a button label it shows any other way. None for a
 * section without code, or one read by a contract of its own.
 */
export function markedTextProblems(def: ComponentDefinition): string[] {
  // Sections read by a contract of their own (a header, a table, a form, a video) are not read from their markers.
  if (def.kind !== 'code' || typeof def.source !== 'string' || shippedCode({ components: {} } as unknown as ProjectState, def)) return [];
  const { markers, props, assigned, disjuncts, text, pathOf, resolve } = readSource(def);
  const out: string[] = [];
  const problem = (path: string, message: string) => out.push(`${def.componentId} ${path}: ${message}`);
  const declared = def.shownWhen ?? {};
  const byPath = new Map<string, Marker[]>();
  for (const m of markers) byPath.set(m.path, [...(byPath.get(m.path) ?? []), m]);
  for (const path of Object.keys(declared)) if (!byPath.has(path)) problem(path, 'shownWhen names text the markup does not mark.');

  for (const [path, at] of byPath) {
    const [head, field] = path.split('.');
    const list = field !== undefined && def.properties[head]?.type === 'list' ? head : undefined;
    /** Whether a condition holds wherever the text has words: it tests that text, the list it is an item of, or an `||` with either among its parts. */
    const implied = (a: Atom): boolean => {
      if (a.kind === 'has') return !a.negated && (a.path === path || a.path === list);
      return a.kind === 'other' && !a.negated && disjuncts(a.node, a.scope).some((d) => {
        const call = d.node.type === 'ChainExpression' ? (d.node.expression as AstNode) : d.node;
        if (call.type !== 'CallExpression' || (call.callee as AstNode).name !== 'has') return false;
        const tested = pathOf((call.arguments as AstNode[])[0], d.scope);
        return tested === path || tested === list;
      });
    };
    const schemas = field === undefined ? def.properties : list ? (def.properties[head] as { fields: ComponentDefinition['properties'] }).fields : undefined;
    const label = field ?? head;
    const links = schemas ? Object.keys(schemas).filter((k) => schemas[k].type === 'link' && labelKeyFor(k) === label) : [];
    if (links.length > 1) problem(path, `the links ${links.join(' and ')} both name it as their label.`);
    const link = links[0];

    // Each place the markup shows it, as the conditions a declaration can say, and what else it is shown under.
    const places = at.map((m) => {
      const atoms = m.atoms.filter((a) => !implied(a));
      const variant: Record<string, Set<string>> = {};
      for (const a of atoms) if (a.kind === 'variant') variant[a.axis] = new Set([...(variant[a.axis] ?? a.options)].filter((o) => a.options.has(o)));
      const tested = { has: atoms.flatMap((a) => (a.kind === 'has' && !a.negated ? [a.path] : [])), lacks: atoms.flatMap((a) => (a.kind === 'has' && a.negated ? [a.path] : [])), variant };
      return { m, tested, key: conditionKey(tested), other: atoms.filter((a) => a.kind === 'other').map((a) => (a as { text: string }).text) };
    });
    const alternatives = ((v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]))(declared[path]) as TextShownWhen[];
    const unconditional = places.some((p) => p.key === conditionKey({}));
    const shownUnder = [...new Set(places.map((p) => p.key))].sort();
    const declaredUnder = [...new Set(alternatives.map(conditionKey))].sort();
    // A declaration of parts alone says no condition: a button's, which must name its parts wherever it shows.
    let conditionsHold = true;
    if (unconditional && alternatives.some((w) => conditionKey(w) !== conditionKey({}))) {
      problem(path, 'the markup shows it somewhere under no condition shownWhen can say, so it declares none beyond its parts.');
      conditionsHold = false;
    } else if (!unconditional && JSON.stringify(shownUnder) !== JSON.stringify(declaredUnder)) {
      problem(path, `shownWhen does not declare the conditions the markup shows it under: ${places.map((p) => p.key).join(' or ')} (declared: ${declaredUnder.join(' or ') || 'none'}).`);
      conditionsHold = false;
    }
    // Each declared part path is one the text sits in where the markup shows it under that set's conditions (once the
    // sets themselves hold, so a wrong set is one problem, not one per part).
    const within = (chain: string[], parts: string[]) => parts.every((part, i) => chain.indexOf(part) >= 0 && (i === 0 || chain.indexOf(part) > chain.indexOf(parts[i - 1])));
    if (conditionsHold)
      for (const w of alternatives)
        for (const parts of w.parts ?? []) if (!places.some((p) => p.key === conditionKey(w) && within(p.m.parts, parts))) problem(path, `it is not inside the parts ${parts.join(' › ')}.`);

    for (const { m, other, key } of places) {
      const tagName = String(m.tag.name);
      // A name the code works out (`appearance={secondaryAppearance}`) is read as what it stands for.
      const given = attributeExpression(m.tag, 'appearance');
      const appearance = given?.type === 'Identifier' ? (resolve(String(given.name), m.scope, new Set())?.expression ?? given) : given;
      const written = attribute(m.tag, 'appearance')?.value;
      const shownAs = appearance ? [...nodesIn(appearance)].map((n) => literal(n)).filter((o): o is string => o !== undefined) : Array.isArray(written) ? written.map((t) => String((t as AstNode).data ?? '')) : [];
      // Shown as a button: a literal one, or an appearance the code works out some other way, which may be one.
      const button = shownAs.some((a) => BUTTON.has(a)) || (!!appearance && !shownAs.length);
      // Both ways: a label beside a link of its own is the words of a button showing that link, and the words of a
      // button are the label beside the link it shows. A plain link's words show whether it goes anywhere or not.
      if (!link) {
        if (tagName === 'SoLink' && button) problem(path, 'marks the words of a button whose destination is not the property its label names (labelKeyFor).');
        continue;
      }
      if (tagName !== 'SoLink') {
        problem(path, `a label beside the link ${link} is marked on <${tagName}>, not the button that shows it.`);
        continue;
      }
      const destination = attributeExpression(m.tag, 'link');
      // Read as the placement gives it: never renamed, worked out again, reassigned or bound to something else where it is shown.
      const bound = !!destination && (list ? pathOf(destination, m.scope) === `${list}.${link}` : destination.type === 'Identifier' && destination.name === link && props.get(link) === link && !assigned.has(link) && !m.scope.has(link));
      if (!bound) problem(path, `its button's destination is not the placement's own ${link}.`);
      if (!shownAs.length || !shownAs.every((a) => BUTTON.has(a))) problem(path, 'its link is not shown as a button.');
      if ((m.tag.attributes as AstNode[]).some((a) => a.type === 'SpreadAttribute' || (a.type === 'Attribute' && /^(onclick|so_control|stateAction|card|button)$/.test(String(a.name))))) problem(path, 'its button does more than go to its link.');
      // A button is reported while the markup renders it: only under conditions a declaration can say, and hidden with every part it sits in.
      for (const o of other) problem(path, `the markup shows its button only while ${o}, which shownWhen cannot say.`);
      const covered = m.parts.length ? alternatives.some((w) => conditionKey(w) === key && m.parts.every((part) => (w.parts ?? []).flat().includes(part))) : true;
      if (conditionsHold && !covered) problem(path, `shownWhen does not declare the parts its button sits in: ${m.parts.join(' › ')}.`);
    }
    void text;
  }
  return out;
}
