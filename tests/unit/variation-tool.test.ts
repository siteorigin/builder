/**
 * inspect_variation (#5178, src/agent/variation-tool.ts): a component read from a design branch carries its code only as
 * the run may read code, whether the code is kept in its definition or in a file of its own.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { ComponentDefinition } from '@shared/types';
import type { DesignStateDocs } from '@shared/design-diff';
import { runInspectVariation, type InspectVariationArgs, type VariationToolHost } from '../../src/agent/variation-tool';

const SCRIPT = '<script>let open = $state(false);</script>\n<button onclick={() => (open = !open)}>Menu</button>\n';

/** A branch whose one component keeps its code in its definition, with the code each run may read given beside it. */
function branch(code: Record<string, string>) {
  const s = createStarterState('business', 'Branch', false);
  const [def] = Object.values(s.components);
  const coded = { ...def, source: SCRIPT } as ComponentDefinition;
  const docs: DesignStateDocs = {
    site: s.site,
    tokens: s.tokens,
    themeLock: s.themeLock,
    pages: s.pages,
    components: { ...s.components, [def.id]: coded },
    code
  };
  const host = {
    variationDocs: async (id: string) =>
      id === 'c_dark' ? { ok: true as const, headStateRef: 's_head', docs } : { ok: false as const, reason: 'not-named' as const }
  };
  return { id: def.id, host };
}

/** A read whole: its parts read on from each `nextOffset` and put together. */
async function readWhole(args: InspectVariationArgs, host: VariationToolHost): Promise<Record<string, any>> {
  let r = await runInspectVariation(args, host);
  if (!r.ok) throw new Error(JSON.stringify(r));
  let content = r.content as Record<string, any>;
  if (typeof content.json !== 'string') return content;
  let text = content.json;
  while (content.nextOffset !== null) {
    r = await runInspectVariation({ ...args, offset: content.nextOffset }, host);
    if (!r.ok) throw new Error(JSON.stringify(r));
    content = r.content as Record<string, any>;
    text += content.json;
  }
  return JSON.parse(text);
}

describe('inspect_variation reads a component (#5178)', () => {
  it('leaves out its code when the run may not read code, even code kept in the definition', async () => {
    const { id, host } = branch({});
    const read = await readWhole({ conversationId: 'c_dark', read: 'component', definitionId: id }, host);
    expect(read.definition.id).toBe(id);
    expect(read.definition.source).toBeUndefined();
    expect(read.source).toBeUndefined();
    expect(JSON.stringify(read)).not.toContain('$state');
  });

  it('gives its code as source when the run may read it', async () => {
    const { id, host } = branch({});
    const withCode = {
      variationDocs: async (c: string) => {
        const got = await host.variationDocs(c);
        return got.ok ? { ...got, docs: { ...got.docs, code: { [id]: SCRIPT } } } : got;
      }
    };
    const whole = await readWhole({ conversationId: 'c_dark', read: 'component', definitionId: id }, withCode);
    expect(whole.source).toBe(SCRIPT);
    expect(whole.definition.source).toBeUndefined();
  });
});
