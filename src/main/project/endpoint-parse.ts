/**
 * What the main process reads of an endpoint's or a params module's code by parsing it, never running or resolving it
 * (#4281): the Endpoints editor's marks as it is typed, whether an assistant's endpoint parses, whether an endpoint is
 * always prerendered, and which parameter matchers a params module defines. Each runs in a task thread
 * (thread-tasks/endpoint-check.ts, asked through endpoint-checks.ts), so a large module's parse never holds up the main
 * process. Imports only the parsers (loaded on their first read) and the shared names they check against, so it runs
 * in a thread as it is.
 */
import type { EndpointSyntax } from '@agent/endpoint-tools';
import type { EndpointLanguage } from '@shared/endpoints';
import { variablesRead } from '@shared/endpoint-reads';
import { isPublicEnvName } from '@shared/endpoint-env';
import { acorn, acornTsParser, svelteCompiler } from '../lazy-packages';

/** The opening of the script an endpoint's text is parsed in, for its syntax alone (endpointSyntax). */
const scriptOpen = (language: EndpointLanguage) => `<script module${language === 'ts' ? ' lang="ts"' : ''}>`;

/** A problem the Endpoints editor marks in an endpoint's text as it is typed: line from 1, column from 0. */
export interface EndpointDiagnostic {
  message: string;
  line: number;
  column: number;
  severity: 'error';
}

/**
 * What the Endpoints editor marks in an endpoint's text as it is typed (#3050): the syntax error that stops it parsing,
 * or else each variable a static named import from `$app/env/private` or `$app/env/public` reads that `declared` (the
 * names the project declares, when the panel manages its declarations; null when it does not, or they are not known)
 * leaves out of that module, which SvelteKit refuses as it builds the endpoint: one never declared, or one declared in
 * the other module (#3041), a name starting with PUBLIC_ being public and every other private; and, whoever declares
 * them, a default import of either, which has none. The text is parsed as
 * a module of its own, by acorn (with TypeScript for a `.ts` endpoint); nothing is run or resolved.
 */
export function endpointDiagnostics(language: EndpointLanguage, text: string, declared: readonly string[] | null): EndpointDiagnostic[] {
  type Node = {
    type?: string;
    loc?: { start: { line: number; column: number } };
    importKind?: string;
    source?: { value?: unknown };
    specifiers?: Node[];
    imported?: { name?: unknown; value?: unknown };
  };
  // TypeScript as acorn reads it, the way the Svelte compiler does, so an endpoint is parsed as the module it is. Taken
  // before the parse: a parser that cannot be loaded fails the check, never marking the author's code.
  const parser = language === 'ts' ? acornTsParser() : acorn().Parser;
  let body: Node[];
  try {
    const options = { ecmaVersion: 'latest', sourceType: 'module', locations: true } as const;
    body = (parser.parse(text, options) as unknown as { body: Node[] }).body;
  } catch (e) {
    const loc = (e as { loc?: { line?: unknown; column?: unknown } }).loc;
    const why = (e instanceof Error ? e.message : String(e)).split('\n')[0].replace(/\s*\(\d+:\d+\)$/, '');
    return [
      {
        message: why || 'This code does not parse',
        line: typeof loc?.line === 'number' ? loc.line : 1,
        column: typeof loc?.column === 'number' ? loc.column : 0,
        severity: 'error'
      }
    ];
  }
  const known = declared && new Set(declared);
  const found: EndpointDiagnostic[] = [];
  for (const n of body) {
    const from = n.source?.value;
    if (n.type !== 'ImportDeclaration' || n.importKind === 'type' || (from !== '$app/env/private' && from !== '$app/env/public')) continue;
    const wantsPublic = from === '$app/env/public';
    for (const s of n.specifiers ?? []) {
      if ((s.type !== 'ImportSpecifier' && s.type !== 'ImportDefaultSpecifier') || s.importKind === 'type' || !s.loc) continue;
      const name = s.type === 'ImportDefaultSpecifier' ? 'default' : String(s.imported?.name ?? s.imported?.value ?? '');
      if (!name) continue;
      const at = { line: s.loc.start.line, column: s.loc.start.column, severity: 'error' as const };
      // Each variable is a named export of its own, whoever declares them: the module has no default one.
      if (name === 'default')
        found.push({
          message: `${from} has no default export: import each variable by its name, as in import { ${wantsPublic ? 'PUBLIC_MAP_KEY' : 'CRM_KEY'} } from '${from}'.`,
          ...at
        });
      else if (!known) continue;
      else if (!known.has(name))
        found.push({
          message: `${name} is not a declared environment variable, so the endpoint can’t read it: add it under Environment variables below, or check its spelling.`,
          ...at
        });
      else if (isPublicEnvName(name) !== wantsPublic)
        found.push({
          message: wantsPublic
            ? `${name} is a private variable, which $app/env/public doesn’t have: import it from $app/env/private.`
            : `${name} is a public variable, which $app/env/private doesn’t have: import it from $app/env/public.`,
          ...at
        });
    }
  }
  return found;
}

/**
 * Whether an endpoint's text parses as a JavaScript or TypeScript module, without running or resolving anything:
 * JavaScript by acorn, TypeScript by the Svelte compiler's parser (acorn, with TypeScript) as a module script. The
 * program parsed also says which variables the code reads.
 */
export function endpointSyntax(language: EndpointLanguage, text: string): EndpointSyntax {
  // Loaded before the parse: a parser that cannot be loaded fails the check, never reported as the endpoint's mistake.
  const js = language === 'js' ? acorn() : null;
  const svelte = js ? null : svelteCompiler();
  try {
    // JavaScript is read as it is, a module of its own.
    if (js) return { ok: true, reads: variablesRead(js.parse(text, { ecmaVersion: 'latest', sourceType: 'module', locations: true })) };
    // TypeScript is read as a component's module script, which a closing tag anywhere in it would end early: written
    // as <\/script, which means the same in a string or a pattern, it cannot.
    const close = /<\/script/i.exec(text);
    if (close) {
      const line = text.slice(0, close.index).split('\n').length;
      return { ok: false, message: `Line ${line}: write </script as <\\/script, which means the same in a string or a pattern.`, line };
    }
    const script = svelte!.parse(`${scriptOpen(language)}${text}</script>`, { modern: true }).module;
    return { ok: true, reads: variablesRead(script?.content) };
  } catch (e) {
    // Acorn's own position: line from 1, column from 0.
    const loc = (e as { loc?: { line?: unknown; column?: unknown } }).loc;
    if (language === 'js' && typeof loc?.line === 'number' && typeof loc.column === 'number') {
      const why = (e instanceof Error ? e.message : String(e)).replace(/\s*\(\d+:\d+\)$/, '');
      return { ok: false, message: `Line ${loc.line}, column ${loc.column + 1}: ${why}.`, line: loc.line, column: loc.column + 1 };
    }
    const start = (e as { start?: { line?: unknown; column?: unknown } }).start;
    const line = typeof start?.line === 'number' ? start.line : undefined;
    const column = typeof start?.column === 'number' ? start.column - (line === 1 ? scriptOpen(language).length : 0) : undefined;
    const why = (e instanceof Error ? e.message : String(e))
      .split('\n')[0]
      .replace(/^[a-z_]+:\s*/i, '')
      .replace(/\s*https:\/\/svelte\.dev\S*$/, '');
    return {
      ok: false,
      message: `${line !== undefined ? `Line ${line}${column !== undefined ? `, column ${column + 1}` : ''}: ` : ''}${why || 'it does not parse'}.`,
      ...(line !== undefined ? { line } : {}),
      ...(column !== undefined ? { column: column + 1 } : {})
    };
  }
}

/**
 * Whether an endpoint is always prerendered: it exports `const prerender = true` at the top level, which is the only way
 * a +server file is (layouts' options do not reach it). Missing, false, 'auto', anything computed or re-exported, and
 * text that does not parse all say no, so a static website's export is warned of it (#2141).
 */
export function endpointPrerenders(language: EndpointLanguage, text: string): boolean {
  // Loaded before the parse: a parser that cannot be loaded fails the check rather than counting the endpoint as dynamic.
  const js = language === 'js' ? acorn() : null;
  const svelte = js ? null : svelteCompiler();
  let body: unknown[];
  try {
    if (js) body = js.parse(text, { ecmaVersion: 'latest', sourceType: 'module' }).body;
    else {
      if (/<\/script/i.test(text)) return false;
      body =
        (svelte!.parse(`${scriptOpen(language)}${text}</script>`, { modern: true }).module?.content as { body?: unknown[] } | undefined)
          ?.body ?? [];
    }
  } catch {
    return false;
  }
  type Node = {
    type?: string;
    declaration?: Node | null;
    declarations?: Node[];
    kind?: string;
    id?: Node;
    name?: string;
    init?: Node | null;
    value?: unknown;
    expression?: Node;
  };
  // `true as const` and `true satisfies boolean` are true too.
  const literal = (n: Node | null | undefined): unknown =>
    n?.type === 'TSAsExpression' || n?.type === 'TSSatisfiesExpression'
      ? literal(n.expression)
      : n?.type === 'Literal'
        ? n.value
        : undefined;
  return (body as Node[]).some(
    (n) =>
      n.type === 'ExportNamedDeclaration' &&
      n.declaration?.type === 'VariableDeclaration' &&
      n.declaration.kind === 'const' &&
      !!n.declaration.declarations?.some((d) => d.id?.type === 'Identifier' && d.id.name === 'prerender' && literal(d.init) === true)
  );
}

/** A node of a params module's tree, read by its type. */
type Node = { type: string; [key: string]: unknown };

/** An expression with what TypeScript wraps around it taken off: `{ … } satisfies ParamMatchers`, `{ … } as const`. */
function unwrapped(n: Node | null | undefined): Node | null {
  while (
    n &&
    (n.type === 'TSSatisfiesExpression' ||
      n.type === 'TSAsExpression' ||
      n.type === 'TSNonNullExpression' ||
      n.type === 'ParenthesizedExpression')
  )
    n = n.expression as Node;
  return n ?? null;
}

const isFunction = (n: Node | null) => n?.type === 'ArrowFunctionExpression' || n?.type === 'FunctionExpression';

/**
 * The matchers a params module's text exports as `params`, each with whether SvelteKit can run it: every key of the
 * object `defineParams({ … })` (from `@sveltejs/kit/params`) makes, and of an object literal exported as it is, where a
 * plain function is no matcher SvelteKit can call (it calls a Standard Schema's validate) and anything else may be one.
 * An empty map when the module exports no `params`. Null when that cannot be told without running it (the text does
 * not parse, `params` is built some other way or comes from another module, the object spreads another in).
 */
export function paramsModuleMatchers(text: string, language: 'js' | 'ts'): Map<string, boolean> | null {
  // Loaded before the parse: a parser that cannot be loaded fails the check, never taken for a module it cannot read
  // (which would let the endpoint be made).
  const parser = language === 'ts' ? acornTsParser() : acorn().Parser;
  let body: Node[];
  try {
    body = (parser.parse(text, { ecmaVersion: 'latest', sourceType: 'module' }) as unknown as { body: Node[] }).body;
  } catch {
    return null;
  }
  const declared = new Map<string, Node | null>();
  const defineParams = new Set<string>();
  for (const n of body) {
    if (n.type === 'ImportDeclaration' && (n.source as Node).value === '@sveltejs/kit/params' && n.importKind !== 'type')
      for (const s of n.specifiers as Node[])
        if (
          s.type === 'ImportSpecifier' &&
          s.importKind !== 'type' &&
          ((s.imported as Node).name ?? (s.imported as Node).value) === 'defineParams'
        )
          defineParams.add((s.local as Node).name as string);
    const decl = n.type === 'ExportNamedDeclaration' ? (n.declaration as Node | null) : n;
    if (decl?.type !== 'VariableDeclaration') continue;
    for (const d of decl.declarations as Node[]) {
      const id = d.id as Node;
      if (id.type === 'Identifier') declared.set(id.name as string, unwrapped(d.init as Node | null));
    }
  }
  let value: Node | null | undefined;
  for (const n of body) {
    if (n.type === 'ExportAllDeclaration' && n.exportKind !== 'type') return null;
    if (n.type !== 'ExportNamedDeclaration' || n.exportKind === 'type') continue;
    const decl = n.declaration as Node | null;
    if (
      decl?.type === 'VariableDeclaration' &&
      (decl.declarations as Node[]).some((d) => (d.id as Node).type === 'Identifier' && (d.id as Node).name === 'params')
    )
      value = declared.get('params');
    for (const s of (n.specifiers as Node[] | undefined) ?? []) {
      const exported = s.exported as Node;
      if ((exported.name ?? exported.value) !== 'params' || s.exportKind === 'type') continue;
      // Exported from another module, or a binding imported from one: what it holds is not in this text.
      const local = String((s.local as Node).name ?? (s.local as Node).value);
      if (n.source || !declared.has(local)) return null;
      value = declared.get(local);
    }
  }
  if (value === undefined) return new Map();
  let object = value;
  let defined = false;
  if (
    value?.type === 'CallExpression' &&
    (value.callee as Node).type === 'Identifier' &&
    defineParams.has((value.callee as Node).name as string) &&
    (value.arguments as Node[]).length === 1
  ) {
    object = unwrapped((value.arguments as Node[])[0]);
    defined = true;
  }
  if (object?.type !== 'ObjectExpression') return null;
  const keys = new Map<string, boolean>();
  for (const p of object.properties as Node[]) {
    if (p.type !== 'Property' || p.computed) return null;
    const key = p.key as Node;
    const name = String(key.type === 'Identifier' ? key.name : key.value);
    // `__proto__: …` sets the object's prototype: no key of its own.
    if (name === '__proto__' && !p.shorthand && !p.method) continue;
    // defineParams takes a function or a schema: a number, text or list is neither. Outside it, a getter's value is what
    // it returns, which may be a schema, but a plain function or method is no matcher on its own.
    const v = unwrapped(p.value as Node);
    keys.set(
      name,
      defined
        ? !['Literal', 'TemplateLiteral', 'ArrayExpression'].includes(v?.type ?? '')
        : p.kind !== 'init' || !(p.method || isFunction(v))
    );
  }
  return keys;
}

/**
 * The specifiers an endpoint's text imports, re-exports or loads with `import()` or TypeScript's `import x =
 * require()` (#4549), each written as a plain string (a literal, or a template with nothing put in it, under any
 * `as`, `satisfies`, `<T>` or `!`), as acorn reads the module (with TypeScript for a `.ts` endpoint): never one in a comment
 * or a string, nor a type-only one, which the build erases. Null when it does not parse.
 */
export function endpointImports(language: EndpointLanguage, text: string): string[] | null {
  const parser = language === 'ts' ? acornTsParser() : acorn().Parser;
  let root: unknown;
  try {
    root = parser.parse(text, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch {
    return null;
  }
  const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const plain = (source: unknown): string | null => {
    let node = isRecord(source) ? unwrapped(source as Node) : null;
    while (node?.type === 'TSTypeAssertion') node = unwrapped(node.expression as Node);
    if (!isRecord(node)) return null;
    if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
    if (node.type !== 'TemplateLiteral' || !Array.isArray(node.expressions) || node.expressions.length || !Array.isArray(node.quasis))
      return null;
    const cooked = (node.quasis[0] as { value?: { cooked?: unknown } } | undefined)?.value?.cooked;
    return typeof cooked === 'string' ? cooked : null;
  };
  const out: string[] = [];
  // Walked with a stack of its own: a module's tree can be deeper than the call stack.
  const stack: unknown[] = [root];
  while (stack.length) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      for (const item of node as unknown[]) if (item && typeof item === 'object') stack.push(item);
      continue;
    }
    if (!isRecord(node)) continue;
    const typeOnly = node.importKind === 'type' || node.exportKind === 'type';
    if (
      !typeOnly &&
      ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(String(node.type))
    ) {
      const spec = plain(node.source);
      if (spec !== null) out.push(spec);
    }
    const ref = node.type === 'TSImportEqualsDeclaration' && !typeOnly && isRecord(node.moduleReference) ? node.moduleReference : null;
    if (ref?.type === 'TSExternalModuleReference') {
      const spec = plain(ref.expression);
      if (spec !== null) out.push(spec);
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
  }
  return out;
}

/** One parse of an endpoint's or a params module's text, as a task thread is asked for it. */
export type EndpointCheck =
  | { kind: 'diagnostics'; language: EndpointLanguage; text: string; declared: string[] | null }
  | { kind: 'syntax'; language: EndpointLanguage; text: string }
  | { kind: 'prerenders'; language: EndpointLanguage; text: string }
  | { kind: 'matchers'; language: 'js' | 'ts'; text: string }
  | { kind: 'imports'; language: EndpointLanguage; text: string };

/** What each kind of check answers. */
export interface EndpointCheckAnswers {
  diagnostics: EndpointDiagnostic[];
  syntax: EndpointSyntax;
  prerenders: boolean;
  matchers: Map<string, boolean> | null;
  imports: string[] | null;
}

/** `check`, made here. */
export function checkEndpointHere<C extends EndpointCheck>(check: C): EndpointCheckAnswers[C['kind']] {
  const answer =
    check.kind === 'diagnostics'
      ? endpointDiagnostics(check.language, check.text, check.declared)
      : check.kind === 'syntax'
        ? endpointSyntax(check.language, check.text)
        : check.kind === 'prerenders'
          ? endpointPrerenders(check.language, check.text)
          : check.kind === 'imports'
            ? endpointImports(check.language, check.text)
            : paramsModuleMatchers(check.text, check.language);
  return answer as EndpointCheckAnswers[C['kind']];
}
