import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { bundleBrowserScript } from '../../scripts/browser-bundle';
// The modules are read from disk below, which Vitest's import graph can't see: these let a change to the entry or to
// any module in src/runtime/bridge/, a new one nothing imports yet included, pick this test (`vitest --changed`).
import '../../src/runtime/bridge.client.js?raw';
import.meta.glob('../../src/runtime/bridge/*.js', { query: '?raw', eager: true });

/**
 * The preview bridge's modules (src/runtime/bridge/, #3722) only declare when they load. What one adds to the page (its
 * listeners, observers and patches) it adds in its install function, and the entry, src/runtime/bridge.client.js,
 * runs every install once, in the order the bridge has always added them, before anything else: listeners for the
 * same event run in the order they were added, and mutation observers are told of a change in the order they were
 * made. Modules load in esbuild's order, which follows their imports (and they import one another in cycles), so a
 * statement run as its module loaded would run out of that order, and a load-time read of another bridge module's
 * export could find it not set yet (esbuild makes every `const` a `var`).
 */
const DIR = resolve('src/runtime/bridge');
const ENTRY = resolve('src/runtime/bridge.client.js');
const MODULES = readdirSync(DIR)
  .filter((f) => f.endsWith('.js'))
  .sort();

/** The installs, in the order the bridge runs them: a file dragged over the page is told to the editor (#4563). */
const STARTUP = [
  'installNavigation',
  'installGhost',
  'installKeepInView',
  'installScrollTo',
  'installEditMode',
  'installCursor',
  'installForms',
  'installTextFocus',
  'installToolbar',
  'installForcedStates',
  'installReplay',
  'installScrollMotionPreview',
  'installCommands',
  'installBoardZoom',
  'installPageWatch',
  'installFileDrag',
  'installReporting',
  'installViteOverlay'
];

const parse = (file: string) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const sources = new Map(MODULES.map((name) => [name, parse(join(DIR, name))]));
const entry = parse(ENTRY);

/** The bridge module an import names, or null for one outside src/runtime/bridge/. */
function bridgeModule(from: string, specifier: string): string | null {
  const file = resolve(dirname(from), specifier.endsWith('.js') ? specifier : `${specifier}.js`);
  return dirname(file) === DIR ? file.slice(DIR.length + 1) : null;
}

/** Every name a module imports from the bridge's other modules (named, default or namespace), but for state.js. */
function bridgeImports(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const st of source.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const from = bridgeModule(source.fileName, st.moduleSpecifier.text);
    if (!from || from === 'state.js') continue;
    const clause = st.importClause;
    if (clause?.name) names.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) names.add(bindings.name.text);
    else if (bindings) for (const el of bindings.elements) names.add(el.name.text);
  }
  return names;
}

const unwrap = (n: ts.Node): ts.Node => (ts.isParenthesizedExpression(n.parent) ? unwrap(n.parent) : n);

/**
 * Every node `node` evaluates when it runs, as a module's top level does when it loads: a function's body only when
 * it is called right away or handed to a call (a callback such as map's), and of a class only what runs when it is
 * defined (what it extends, computed names, static fields and blocks).
 */
function eachRunNow(node: ts.Node, visit: (n: ts.Node) => void): void {
  const walk = (n: ts.Node): void => {
    if (ts.isFunctionLike(n) && n !== node) {
      const outer = unwrap(n);
      const called =
        ts.isCallExpression(outer.parent) && (outer.parent.expression === outer || outer.parent.arguments.includes(outer as ts.Expression));
      if (!called) return;
    }
    if (ts.isClassLike(n)) {
      for (const clause of n.heritageClauses ?? []) walk(clause);
      for (const member of n.members) {
        if (member.name && ts.isComputedPropertyName(member.name)) walk(member.name);
        const isStatic = ts.canHaveModifiers(member) && ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
        if (ts.isClassStaticBlockDeclaration(member) || (isStatic && ts.isPropertyDeclaration(member))) ts.forEachChild(member, walk);
      }
      return;
    }
    visit(n);
    ts.forEachChild(n, walk);
  };
  walk(node);
}

/** Calls, assignments and objects that change the page or start something when they run. */
const EFFECT_CALLS = new Set([
  'addEventListener',
  'removeEventListener',
  'observe',
  'disconnect',
  'setAttribute',
  'removeAttribute',
  'toggleAttribute',
  'appendChild',
  'append',
  'prepend',
  'insertBefore',
  'replaceChildren',
  'remove',
  'postMessage',
  'dispatchEvent',
  'define',
  'setTimeout',
  'setInterval',
  'requestAnimationFrame',
  'queueMicrotask',
  'fetch'
]);
const EFFECT_OBJECTS = new Set([
  'MutationObserver',
  'ResizeObserver',
  'IntersectionObserver',
  'PerformanceObserver',
  'Worker',
  'WebSocket',
  'EventSource',
  'BroadcastChannel'
]);
function effect(n: ts.Node): string | null {
  if (ts.isCallExpression(n)) {
    const callee = n.expression;
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : null;
    if (name && EFFECT_CALLS.has(name)) return `calls ${name}`;
  }
  if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && EFFECT_OBJECTS.has(n.expression.text))
    return `makes a ${n.expression.text}`;
  if (
    ts.isBinaryExpression(n) &&
    n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
    (ts.isPropertyAccessExpression(n.left) || ts.isElementAccessExpression(n.left))
  )
    return `sets ${n.left.getText()}`;
  if (ts.isDeleteExpression(n)) return `deletes ${n.expression.getText()}`;
  return null;
}

/** A name read where it is written, not a property's name or a key. */
const isRead = (n: ts.Identifier) =>
  !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n);

describe('the preview bridge modules', () => {
  it('only declare when they load', () => {
    const run: string[] = [];
    for (const [name, source] of sources) {
      for (const st of source.statements) {
        if (ts.isImportDeclaration(st) || ts.isFunctionDeclaration(st) || ts.isVariableStatement(st) || ts.isClassDeclaration(st)) {
          if (!ts.isFunctionDeclaration(st))
            eachRunNow(st, (n) => {
              const what = effect(n);
              if (what) run.push(`${name}: ${what}`);
            });
          continue;
        }
        run.push(`${name}: ${st.getText().slice(0, 80)}`);
      }
    }
    expect(run).toEqual([]);
  });

  it('read nothing of one another while they load', () => {
    const early: string[] = [];
    for (const [name, source] of sources) {
      const imported = bridgeImports(source);
      for (const st of source.statements) {
        if (!ts.isVariableStatement(st) && !ts.isClassDeclaration(st)) continue;
        eachRunNow(st, (n) => {
          if (ts.isIdentifier(n) && isRead(n) && imported.has(n.text)) early.push(`${name}: ${n.text}`);
        });
      }
    }
    expect(early).toEqual([]);
    // What every module may read while it loads: state.js loads first because it imports nothing.
    expect(
      sources
        .get('state.js')!
        .statements.filter(ts.isImportDeclaration)
        .map((s) => s.getText())
    ).toEqual([]);
  });

  it('are each installed once, by the entry, in the bridge’s startup order, before it does anything else', () => {
    const exported = [...sources].flatMap(([name, source]) =>
      source.statements
        .filter((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && !!s.name && /^install[A-Z]/.test(s.name.text))
        .map((s) => `${name}: ${s.name!.text}`)
    );
    expect(exported.map((e) => e.split(': ')[1]).sort()).toEqual([...STARTUP].sort());
    const body = entry.statements.filter((s) => !ts.isImportDeclaration(s));
    const leading = body
      .slice(0, STARTUP.length)
      .map((s) =>
        ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && s.expression.arguments.length === 0
          ? s.expression.expression.getText()
          : s.getText()
      );
    expect(leading).toEqual(STARTUP);
    // Nothing else names an install: no alias, and no call from anywhere else, later or under a condition.
    const allowed = new Set([...body.slice(0, STARTUP.length).map((s) => (s as ts.ExpressionStatement).expression)]);
    const stray: string[] = [];
    for (const [name, source] of [...sources, ['bridge.client.js', entry] as const]) {
      const visit = (n: ts.Node): void => {
        if (ts.isIdentifier(n) && STARTUP.includes(n.text)) {
          const declared = ts.isFunctionDeclaration(n.parent) && n.parent.name === n;
          const imported = ts.isImportSpecifier(n.parent) && !n.parent.propertyName && source === entry;
          const called = ts.isCallExpression(n.parent) && allowed.has(n.parent);
          if (!declared && !imported && !called) stray.push(`${name}: ${n.parent.getText().slice(0, 80)}`);
        }
        ts.forEachChild(n, visit);
      };
      visit(source);
    }
    expect(stray).toEqual([]);
  });

  it('are all in the bundle the preview is served', async () => {
    const { inputs } = await bundleBrowserScript('src/runtime/bridge.client.js');
    expect(inputs).toEqual(expect.arrayContaining(MODULES.map((name) => join(DIR, name))));
  });
});
