import { describe, expect, it } from 'vitest';
import { compactProjectSummary, projectSummary } from '@agent/context';
import { executeTool, serializeResult, type ToolHost } from '@agent/tools';
import { createStarterState } from '@catalogue/starters';
import type { ProjectState } from '@shared/types';
import { call, finish, setup, useTempDirs } from './helpers/agent-harness';

useTempDirs();

function addPages(state: ProjectState, count = 160) {
  const home = state.pages[state.site.homePageId];
  for (let n = 0; n < count; n++) {
    const id = 'pg_listing_' + n;
    state.pages[id] = {
      ...home,
      id,
      title: 'Venue ' + n,
      route: '/venues/' + n + '/',
      nodes: {},
      rootIds: [],
      ...(n === 99 ? { draft: true } : {})
    };
    state.site.pageOrder.push(id);
  }
  return state;
}

function read(state: ProjectState, args: unknown) {
  const host = { state: () => state, revision: () => 8 } as unknown as ToolHost;
  return executeTool('read_project', JSON.stringify(args), host, 'read');
}

describe('Navigating large projects without exhausting the first turn', () => {
  it('bounds both summaries, retains the open late page and home, and makes the omission explicit', () => {
    const state = addPages(createStarterState('business', 'Venues', false));
    const last = state.site.pageOrder.at(-1)!;
    for (const summary of [projectSummary(state, 8, last), compactProjectSummary(state, 8, last)]) {
      expect(summary.pages.length).toBeLessThanOrEqual(16);
      expect(summary.pages.map((p) => p.id)).toEqual(expect.arrayContaining([last, state.site.homePageId]));
      expect(summary.morePages).toMatchObject({ total: state.site.pageOrder.length });
      expect(JSON.stringify(summary.morePages)).toContain('pageIndex');
      expect(JSON.stringify(summary.pages).length).toBeLessThan(5000);
    }
  });

  it('lets the model read every page in order, in bounded slices, including drafts', async () => {
    const state = addPages(createStarterState('business', 'Venues', false));
    const ids: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const result = await read(state, { sections: ['pageIndex'], offset });
      expect(result.ok).toBe(true);
      const body = JSON.parse(serializeResult(result.content, 'read_project'));
      expect(body).not.toHaveProperty('shell');
      const index = body.pageIndex;
      expect(index.total).toEqual(state.site.pageOrder.length);
      expect(index.items.length).toBeGreaterThan(0);
      expect(JSON.stringify(index).length).toBeLessThan(7000);
      ids.push(...index.items.map((p: { id: string }) => p.id));
      offset = index.nextOffset;
      if (offset !== undefined) expect(offset).toBe(ids.length);
    }
    expect(ids).toEqual(state.site.pageOrder);
    expect((await read(state, { sections: ['pageIndex'], pageQuery: 'Venue 99' })).content).toMatchObject({
      pageIndex: { total: 1, items: [{ id: 'pg_listing_99', draft: true }] }
    });
  });

  it('offers page lookup on demand for a selection that can link to another page', async () => {
    const env = await setup(
      [
        () => [call('more', 'request_tools', { groups: ['selection_fields', 'checks'] })],
        () => [call('find', 'read_project', { sections: ['pageIndex'], pageQuery: 'Venue 112' })],
        () => finish('That page exists.')
      ],
      {
        prepare: (s) => {
          addPages(s);
        },
        capabilities: { toolSelection: 'compact' }
      }
    );
    const state = env.session.state;
    const page = state.pages[state.site.homePageId];
    await env.run('Which page would this link to?', {
      selection: {
        owner: { kind: 'page', id: page.id },
        nodeId: page.rootIds[0],
        instancePath: []
      },
      selectionLabel: 'Hero'
    });
    const [first, next, found] = env.adapter.requests;
    expect(first.tools.some((t) => t.name === 'read_project')).toBe(false);
    expect(next.tools.some((t) => t.name === 'read_project')).toBe(true);
    expect(found.items.at(-1)).toMatchObject({ kind: 'tool_result', isError: false });
    expect(JSON.stringify(found.items.at(-1))).toContain('/venues/112/');
  });

  it('can find a page by title or route without guessing the ID, and rejects misplaced arguments', async () => {
    const state = addPages(createStarterState('business', 'Venues', false));
    for (const pageQuery of ['VENUE 159', '/venues/159/']) {
      expect((await read(state, { sections: ['pageIndex'], pageQuery })).content).toMatchObject({
        pageIndex: { total: 1, items: [{ id: 'pg_listing_159', title: 'Venue 159', route: '/venues/159/' }] }
      });
    }
    for (const args of [
      { pageQuery: 'Outside' },
      { sections: ['pageIndex', 'tokens'] },
      { sections: ['pageIndex'], keys: ['notFoundMessage'] }
    ]) {
      expect((await read(state, args)).content).toMatchObject({ error: { code: 'INVALID_ARGUMENT' } });
    }
  });

  it('keeps an actual small Ask turn within budget and retrieves a late page in a follow-up read', async () => {
    const env = await setup(
      [() => [call('find', 'read_project', { sections: ['pageIndex'], pageQuery: 'Venue 159' })], () => finish('It is /venues/159/.')],
      {
        prepare: (s) => {
          addPages(s);
        },
        capabilities: { toolSelection: 'compact', contextWindowTokens: 16384, maxOutputTokens: 2048 }
      }
    );
    await env.run('What is the address of Venue 159?', { mode: 'ask' });
    const [first, next] = env.adapter.requests;
    expect(JSON.stringify(first.items)).not.toContain('/venues/159/');
    expect(JSON.stringify(first.items)).toContain('pageIndex');
    expect(next.items.at(-1)).toMatchObject({ kind: 'tool_result', isError: false });
    expect(JSON.stringify(next.items.at(-1))).toContain('/venues/159/');
  });
});
