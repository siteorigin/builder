import { describe, it, expect } from 'vitest';
import { createStarterState } from '../../src/catalogue/starters';
import { applyOperations } from '../../src/pipeline/apply';
import type { EditOperation } from '@shared/ops';
import type { ToolHost } from '../../src/agent/tool-host';
import { executeTool } from '../../src/agent/tools';

describe('repairing a rejected native spacing change', () => {
  const fixture = () => {
    const state = createStarterState('business', 'Test', false);
    const page = state.pages[state.site.homePageId];
    const nodeId = page.rootIds[0];
    const op = (property: string, value: unknown) => ({
      type: 'node.setStyle',
      owner: { kind: 'page', id: page.id },
      nodeId,
      partId: 'root',
      scope: 'base',
      property,
      value
    });
    const host = {
      state: () => state,
      revision: () => 7,
      siteWide: () => true,
      diagnostics: () => [],
      apply: async (ops: EditOperation[]) => {
        try {
          const { results } = applyOperations(state, ops);
          return { ok: true, revision: 8, results };
        } catch (e) {
          return { ok: false, revision: 7, error: { code: 'INVALID_ARGUMENT', recoverable: true, message: (e as Error).message } };
        }
      }
    } as unknown as ToolHost;
    const call = async (...operations: unknown[]) =>
      executeTool('apply_operations', JSON.stringify({ expectedRevision: 7, operations }), host, 'edit');
    return { op, call };
  };
  it('gives the failed operation a valid single-value repair without discarding the engine error', async () => {
    const { call, op } = fixture();
    const failed = await call(op('paddingInline', '8px'), op('paddingBlock', '0 var(--so-space-section)'));
    expect(failed.ok).toBe(false);
    expect(failed.content).toMatchObject({
      revision: 7,
      error: {
        code: 'INVALID_ARGUMENT',
        recoverable: true,
        message: expect.stringMatching(/Operation 2 .*not a valid length.*paddingBlockStart.*paddingBlockEnd.*"token"/)
      }
    });
    expect((await call(op('paddingBlockStart', '0px'), op('paddingBlockEnd', { token: 'space.lg' }))).ok).toBe(true);
  });
  it('gives the correct axis, without advice for an unrelated failure', async () => {
    const { call, op } = fixture();
    const failed = await call(op('paddingInline', '4px 10px'));
    expect(JSON.stringify(failed.content)).toContain('paddingInlineStart');
    const unrelated = await call(op('paddingInline', '12px'), op('width', '10px 2px'));
    expect(unrelated.content).toMatchObject({ error: { message: expect.stringMatching(/Operation 2 .*not a valid length/) } });
    expect(JSON.stringify(unrelated.content)).not.toContain('paddingInlineStart');
    const gap = await call(op('gap', '1rem 2rem'));
    expect(gap.content).toMatchObject({ error: { message: expect.stringMatching(/rowGap and columnGap/) } });
  });
});
