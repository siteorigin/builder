/**
 * The orchestrator's split into modules (#3724): `orchestrator.ts` stays the one entry point, exporting what it always
 * has, and the modules it is built from never import it back.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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

/** Every module a source file imports, side-effect imports and re-exports included, as written. */
const imported = (name: string): string[] => {
  const text = readFileSync(fileURLToPath(new URL(`../../src/agent/${name}.ts`, import.meta.url)), 'utf8');
  return [...text.matchAll(/^\s*(?:import|export)\s[^'";]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)].map(
    (m) => m[1] ?? m[2]
  );
};
/** The orchestrator module `specifier` names, relative or through the `@agent` alias, or null for any other. */
const orchestratorModule = (specifier: string): string | null =>
  specifier.match(/^(?:\.\/|@agent\/)(orchestrator(?:-[a-z]+)?)(?:\.ts)?$/)?.[1] ?? null;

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
    const reached = (name: string) =>
      imported(name)
        .map(orchestratorModule)
        .filter((m) => m !== null);
    // The imports are read at all: orchestrator.ts itself reaches every module it is built from.
    expect(reached('orchestrator').sort()).toEqual(
      [
        'orchestrator-conversations',
        'orchestrator-prompts',
        'orchestrator-shared',
        'orchestrator-shared',
        'orchestrator-prompts',
        'orchestrator-shared'
      ].sort()
    );
    for (const name of ['orchestrator-shared', 'orchestrator-prompts', 'orchestrator-conversations'])
      expect(reached(name)).not.toContain('orchestrator');
    // The shared contracts are the leaf: neither the prompts nor the conversations are reached from them.
    expect(reached('orchestrator-shared')).toEqual([]);
  });
});
