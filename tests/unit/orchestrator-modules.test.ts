/**
 * The orchestrator's split into modules (#3724): `orchestrator.ts` stays the one entry point, exporting what it always
 * has, and the modules it is built from never import it back.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as orchestrator from '@agent/orchestrator';
import * as shared from '@agent/orchestrator-shared';
import * as prompts from '@agent/orchestrator-prompts';
import { ConversationStore } from '@agent/orchestrator-conversations';

const source = (name: string) => readFileSync(fileURLToPath(new URL(`../../src/agent/${name}.ts`, import.meta.url)), 'utf8');

describe('orchestrator modules', () => {
  it('exports the same values from orchestrator.ts as before the split', () => {
    expect(Object.keys(orchestrator).sort()).toEqual(
      ['ASK_REPEAT_NUDGE', 'CONTENT_MODE_GUIDANCE', 'LIMITS', 'MAX_ATTACHED_IMAGES', 'Orchestrator', 'UNAPPLIED_EDIT', 'UNAPPLIED_EDIT_CHECK', 'addUsage', 'askDestination', 'claimsEdit', 'endpointGuidance', 'guestRunLabel', 'plainFailure', 'pointsThroughEditor', 'repeatedFailureSummary', 'snapshotReadKey'].sort()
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
    for (const name of ['orchestrator-shared', 'orchestrator-prompts', 'orchestrator-conversations']) {
      expect(source(name)).not.toMatch(/from '\.\/orchestrator'|from '@agent\/orchestrator'/);
    }
    // The shared contracts are the leaf: neither the prompts nor the conversations are reached from them.
    expect(source('orchestrator-shared')).not.toMatch(/from '\.\/orchestrator-/);
  });
});
