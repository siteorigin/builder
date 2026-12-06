/**
 * ProjectSession (src/main/project/session.ts) delegates saved versions and time travel, AI runs, and external changes
 * (#3717), and opening and locking, blobs and conflicts, writing and publishing, commands, and history (#3718) to
 * modules of their own, handing itself over as their host. None of them may import session.ts, even for a
 * type, or the session and its parts would load in a circle; and every function they export stays a method of the
 * session, which their own calls go through, so a spy on the session still sees them.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import * as session from '../../src/main/project/session';
import * as savedVersions from '../../src/main/project/session-saved-versions';
import * as aiRuns from '../../src/main/project/session-ai-runs';
import * as externalChanges from '../../src/main/project/session-external-changes';
import * as projectLocking from '../../src/main/project/session-lock';
import * as canonicalConflicts from '../../src/main/project/session-conflicts';
import * as canonicalWrites from '../../src/main/project/session-writes';
import * as sessionCommands from '../../src/main/project/session-commands';
import * as undoHistory from '../../src/main/project/session-history';
import * as projectLock from '../../src/main/project/project-lock';
import * as shared from '../../src/main/project/session-shared';

/** The modules that take the session as their host, by the name session.ts imports each under. */
const HOSTED = { savedVersions, aiRuns, externalChanges, projectLocking, canonicalConflicts, canonicalWrites, sessionCommands, undoHistory };
const HOSTED_FILES = ['session-saved-versions', 'session-ai-runs', 'session-external-changes', 'session-lock', 'session-conflicts', 'session-writes', 'session-commands', 'session-history'].map((m) => `src/main/project/${m}.ts`);
const MODULES = [...HOSTED_FILES, ...['project-lock', 'session-shared', 'session-types'].map((m) => `src/main/project/${m}.ts`)];
const SESSION = 'src/main/project/session.ts';
const ALIASES: Record<string, string> = { '@shared': 'src/shared', '@engine': 'src/engine', '@generator': 'src/generator', '@catalogue': 'src/catalogue', '@agent': 'src/agent', '@runtime': 'src/runtime', '@renderer': 'src/renderer/src' };

/** The source file a specifier names, or null for a package or an asset. */
function sourceOf(from: string, spec: string): string | null {
  const alias = Object.keys(ALIASES).find((a) => spec === a || spec.startsWith(`${a}/`));
  const base = alias ? resolve(ALIASES[alias] + spec.slice(alias.length)) : spec.startsWith('.') ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  const bare = base.replace(/\.[cm]?js$/, '');
  for (const file of [base, `${bare}.ts`, `${bare}.tsx`, join(base, 'index.ts')]) if (/\.tsx?$/.test(file) && existsSync(file)) return file;
  return null;
}

/** Every module `source` names: imports and re-exports, types included, `import('…')` types and dynamic imports. */
function specifiers(source: ts.SourceFile): string[] {
  const out: string[] = [];
  (function walk(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) out.push(node.moduleSpecifier.text);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) out.push(node.argument.literal.text);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) out.push(node.arguments[0].text);
    ts.forEachChild(node, walk);
  })(source);
  return out;
}

/** Every source file `entry` names, followed all the way, with how each is reached. */
function reached(entry: string): Map<string, string> {
  const via = new Map<string, string>([[resolve(entry), entry]]);
  const queue = [resolve(entry)];
  while (queue.length) {
    const file = queue.pop()!;
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    for (const spec of specifiers(source)) {
      const next = sourceOf(file, spec);
      if (!next || via.has(next)) continue;
      via.set(next, `${via.get(file)} → ${relative(process.cwd(), next).split(sep).join('/')}`);
      queue.push(next);
    }
  }
  return via;
}

describe('the modules ProjectSession delegates to', () => {
  it('never import session.ts, directly or through another module, even for a type', () => {
    for (const entry of MODULES) {
      const via = reached(entry);
      // The walk follows the app's own modules: one that reached nothing would prove nothing.
      expect(via.size, entry).toBeGreaterThan(1);
      expect(via.get(resolve(SESSION)), entry).toBeUndefined();
    }
    // And follows them all the way: the lock file's module reaches the project's types only through another module.
    expect(reached('src/main/project/project-lock.ts').get(resolve('src/shared/types.ts'))).toMatch(/^src\/main\/project\/project-lock\.ts( → \S+)+ → src\/shared\/types\.ts$/);
    // Even a type named through import('…') counts.
    const named = specifiers(ts.createSourceFile('x.ts', "let s: import('./session').ProjectSession; void import('./session.js'); void import(`./session`);", ts.ScriptTarget.Latest, true));
    expect(named.map((spec) => sourceOf(resolve('src/main/project/x.ts'), spec))).toEqual([resolve(SESSION), resolve(SESSION), resolve(SESSION)]);
  });

  it('are each reached from session.ts', () => {
    const via = reached(SESSION);
    for (const entry of MODULES) expect(via.has(resolve(entry)), entry).toBe(true);
  });

  it('call back through the session: every function they export is still a ProjectSession method', () => {
    const exported = Object.values(HOSTED).flatMap((m) => Object.entries(m).filter(([, v]) => typeof v === 'function' && !/^[A-Z]/.test(v.name)).map(([k]) => k));
    expect(exported.length).toBeGreaterThan(200);
    const proto = session.ProjectSession.prototype as unknown as Record<string, unknown>;
    expect(exported.filter((name) => typeof proto[name] !== 'function')).toEqual([]);
    // Each is a delegate that hands the session, then every one of its own parameters in order, to the module's function
    // of the same name.
    const cls = ts.createSourceFile(SESSION, readFileSync(SESSION, 'utf8'), ts.ScriptTarget.Latest, true).statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === 'ProjectSession')!;
    const delegates = new Map<string, string>();
    for (const m of cls.members) {
      const ret = ts.isMethodDeclaration(m) && m.body?.statements.length === 1 ? m.body.statements[0] : null;
      const call = ret && ts.isReturnStatement(ret) && ret.expression && ts.isCallExpression(ret.expression) ? ret.expression : null;
      if (!call || !ts.isPropertyAccessExpression(call.expression) || !ts.isIdentifier(call.expression.expression)) continue;
      const name = (m as ts.MethodDeclaration).name.getText();
      const params = (m as ts.MethodDeclaration).parameters.map((p) => p.name.getText());
      const ns = call.expression.expression.text;
      const forwards = call.arguments.map((a) => a.getText()).join(', ') === ['this.host', ...params].join(', ');
      if (Object.hasOwn(HOSTED, ns) && call.expression.name.text === name && forwards && name in HOSTED[ns as keyof typeof HOSTED]) delegates.set(name, ns);
    }
    expect(exported.filter((name) => !delegates.has(name))).toEqual([]);
    // And none of the modules calls one of those functions itself: always through the session, where a spy sees it.
    // A function of the same name a module imports from outside them (documents.ts's sourcePathOf) is another binding.
    for (const entry of HOSTED_FILES) {
      const source = ts.createSourceFile(entry, readFileSync(entry, 'utf8'), ts.ScriptTarget.Latest, true);
      // Code only: a comment that says "a copy (#1435)" calls nothing.
      const text = ts.createPrinter({ removeComments: true }).printFile(source);
      const imported = new Set<string>();
      for (const node of source.statements) {
        if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
        // Never one of the session's own modules: a function imported from there would bypass the session.
        if (HOSTED_FILES.some((f) => resolve(f) === sourceOf(resolve(entry), (node.moduleSpecifier as ts.StringLiteral).text))) continue;
        const named = node.importClause?.namedBindings;
        if (named && ts.isNamedImports(named)) for (const el of named.elements) imported.add(el.name.text);
      }
      expect(exported.filter((name) => !imported.has(name) && new RegExp(`(?<![.\\w])${name}\\s*\\(`).test(text.replace(new RegExp(`function ${name}\\(`, 'g'), '')))).toEqual([]);
    }
  });

  it('leave session.ts exporting what it did, as the very same values', () => {
    // Every name it exported before the move, values and types alike.
    const before = ['readJson', 'statTrusted', 'DiskConflictError', 'ProjectLockedError', 'ProjectSession', 'ThemeUnavailableError', 'BEFORE_THEME', 'CLEAN_HASHES', 'LOCAL_DIR', 'LOCK_HEARTBEAT_MS', 'LOCK_STALE_MS', 'NO_LOCK', 'ORIGINAL_HANDOVER', 'SOURCE_DRAFTS', 'STARTING_VERSION', 'browserGlobalDiagnostics', 'missingCodeMessage', 'sameContent'];
    const types = ['AiTurnCommitted', 'CommitOptions', 'Conflict', 'ConvertOptions', 'ExportedVersion', 'HistoryEntry', 'LockOwner', 'OpenOptions', 'PendingNotes', 'ReadOnlyInfo', 'SessionEvent'];
    expect(before.filter((name) => !(name in session))).toEqual([]);
    const source = ts.createSourceFile(SESSION, readFileSync(SESSION, 'utf8'), ts.ScriptTarget.Latest, true);
    const exportedTypes = new Set<string>();
    for (const node of source.statements) {
      if ((ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) && node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) exportedTypes.add(node.name.text);
      if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) for (const el of node.exportClause.elements) exportedTypes.add(el.name.text);
    }
    expect(types.filter((name) => !exportedTypes.has(name))).toEqual([]);
    expect(session.STARTING_VERSION).toBe(savedVersions.STARTING_VERSION);
    expect(session.ORIGINAL_HANDOVER).toBe(savedVersions.ORIGINAL_HANDOVER);
    expect(session.BEFORE_THEME).toBe(savedVersions.BEFORE_THEME);
    expect(session.SOURCE_DRAFTS).toBe(aiRuns.SOURCE_DRAFTS);
    expect([session.STARTING_VERSION, session.ORIGINAL_HANDOVER, session.BEFORE_THEME, session.SOURCE_DRAFTS, session.CLEAN_HASHES, session.LOCAL_DIR]).toEqual(['Starting version', 'Original handover', 'Before changing theme', 'ai-runs', '.clean-hashes.json', '.siteorigin']);
    // One class, wherever it is imported from, so `instanceof` holds across the modules.
    expect(session.DiskConflictError).toBe(shared.DiskConflictError);
    expect(new shared.DiskConflictError('siteorigin/site.json')).toBeInstanceOf(session.DiskConflictError);
    expect(session.sameContent).toBe(shared.sameContent);
    // And the names that moved with opening, locking, writing and commands (#3718).
    expect(session.ProjectLockedError).toBe(projectLock.ProjectLockedError);
    expect(session.ThemeUnavailableError).toBe(projectLock.ThemeUnavailableError);
    expect([session.LOCK_HEARTBEAT_MS, session.LOCK_STALE_MS, session.NO_LOCK]).toEqual([projectLock.LOCK_HEARTBEAT_MS, projectLock.LOCK_STALE_MS, projectLock.NO_LOCK]);
    expect([session.LOCK_HEARTBEAT_MS, session.LOCK_STALE_MS, session.NO_LOCK]).toEqual([30_000, 120_000, 'none']);
    expect(session.CLEAN_HASHES).toBe(canonicalWrites.CLEAN_HASHES);
    expect(session.missingCodeMessage).toBe(shared.missingCodeMessage);
    expect(session.browserGlobalDiagnostics).toBe(shared.browserGlobalDiagnostics);
  });
});
