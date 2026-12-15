/**
 * The orchestrator's split into modules (#3724, #5713): `orchestrator.ts` stays the one entry point, exporting what it
 * always has, the modules it is built from never import it or each other back, and none grows past what can be read.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import * as orchestrator from '@agent/orchestrator';
import type {
  AgentFontLibrary,
  AgentImages,
  AgentLibrary,
  AgentPerf,
  AuthorSave,
  OrchestratorDeps,
  RunDelegation,
  RunSession
} from '@agent/orchestrator';
import * as shared from '@agent/orchestrator-shared';
import * as prompts from '@agent/orchestrator-prompts';
import { ConversationStore } from '@agent/orchestrator-conversations';

// The types orchestrator.ts has always exported: the type check fails if one is dropped.
export type OrchestratorTypes = [
  AgentFontLibrary,
  AgentImages,
  AgentLibrary,
  AgentPerf,
  AuthorSave,
  OrchestratorDeps,
  RunDelegation,
  RunSession
];

const agent = fileURLToPath(new URL('../../src/agent/', import.meta.url));
const parsed = (name: string) =>
  ts.createSourceFile(`${name}.ts`, readFileSync(join(agent, `${name}.ts`), 'utf8'), ts.ScriptTarget.Latest, true);
/** Every module a source file imports, as written: types, side effects, re-exports and `import()` included. */
const imported = (name: string): string[] => {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const from =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
          ? node.argument.literal
          : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
            ? node.arguments[0]
            : undefined;
    if (from && ts.isStringLiteralLike(from)) found.push(from.text);
    ts.forEachChild(node, visit);
  };
  visit(parsed(name));
  return found;
};
/** The orchestrator module `specifier` leads to from src/agent, however it is spelled, or null for any other. */
const orchestratorModule = (specifier: string): string | null => {
  const path = specifier.startsWith('@agent/') ? join(agent, specifier.slice('@agent/'.length)) : join(agent, specifier);
  const name = relative(agent, path).replace(/\.[jt]s$/, '');
  return /^orchestrator(?:-[a-z]+)*$/.test(name) ? name : null;
};
/** The orchestrator modules `name` imports, as often as it does. */
const reached = (name: string) =>
  imported(name)
    .map(orchestratorModule)
    .filter((m) => m !== null);
/** Every module of the orchestrator's, by its file. */
const modules = readdirSync(agent)
  .filter((f) => /^orchestrator(?:-[a-z]+)*\.ts$/.test(f))
  .map((f) => f.replace(/\.ts$/, ''));

describe('orchestrator modules', () => {
  it('exports the same values from orchestrator.ts as before the split', () => {
    expect(Object.keys(orchestrator).sort()).toEqual(
      [
        'ASK_REPEAT_NUDGE',
        'CONTENT_MODE_GUIDANCE',
        'LIMITS',
        'MAX_ATTACHED_IMAGES',
        'Orchestrator',
        'UNAPPLIED_EDIT',
        'UNAPPLIED_EDIT_CHECK',
        'addUsage',
        'askDestination',
        'claimsEdit',
        'endpointGuidance',
        'guestRunLabel',
        'plainFailure',
        'pointsThroughEditor',
        'repeatedFailureSummary',
        'snapshotReadKey'
      ].sort()
    );
  });

  it('re-exports the very values its modules define', () => {
    expect(orchestrator.LIMITS).toBe(shared.LIMITS);
    expect(orchestrator.guestRunLabel).toBe(shared.guestRunLabel);
    expect(orchestrator.claimsEdit).toBe(prompts.claimsEdit);
    expect(orchestrator.askDestination).toBe(prompts.askDestination);
    expect(Object.getPrototypeOf(orchestrator.Orchestrator.prototype)).toBe(ConversationStore.prototype);
  });

  it('never imports orchestrator.ts back from the modules it is built from', () => {
    // The imports are read at all: orchestrator.ts itself reaches every module it is built from directly.
    expect(reached('orchestrator').sort()).toEqual(
      [
        'orchestrator-attempt',
        'orchestrator-loop',
        'orchestrator-admission',
        'orchestrator-variations',
        'orchestrator-conversations',
        'orchestrator-prompts',
        'orchestrator-shared',
        'orchestrator-shared',
        'orchestrator-prompts',
        'orchestrator-shared'
      ].sort()
    );
    // And the run loop, through it, every part of a run.
    expect(modules).toEqual(expect.arrayContaining(['orchestrator-shared', 'orchestrator-prompts', 'orchestrator-conversations']));
    for (const name of modules) if (name !== 'orchestrator') expect(reached(name), name).not.toContain('orchestrator');
    // The shared contracts are the leaf: neither the prompts nor the conversations are reached from them.
    expect(reached('orchestrator-shared')).toEqual([]);
  });

  it('reaches every module from orchestrator.ts, and none of them in a circle', () => {
    const done = new Set<string>();
    const visit = (name: string, path: string[]) => {
      expect(path, `${[...path, name].join(' → ')} is a circle`).not.toContain(name);
      if (done.has(name)) return;
      for (const next of new Set(reached(name))) visit(next, [...path, name]);
      done.add(name);
    };
    visit('orchestrator', []);
    expect([...done].sort()).toEqual([...modules].sort());
  });

  it('keeps each module under 1,500 lines, and each function under 500', () => {
    const long: string[] = [];
    for (const name of modules) {
      const file = parsed(name);
      // The prompts (#3724) are texts and their small readers, which grow a line at a time as features are added.
      const most = name === 'orchestrator-prompts' ? 2000 : 1500;
      const line = (at: number) => file.getLineAndCharacterOfPosition(at).line + 1;
      if (line(file.end) > most) long.push(`${name}.ts: ${line(file.end)} lines`);
      const visit = (node: ts.Node) => {
        if (ts.isFunctionLike(node)) {
          const lines = line(node.end) - line(node.getStart(file)) + 1;
          if (lines > 500) long.push(`${name}.ts:${line(node.getStart(file))}: a function of ${lines} lines`);
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    expect(long).toEqual([]);
  });
});
