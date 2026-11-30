/**
 * The assistant makes no dated article page and places neither the Article header nor the News list (#2318): news is
 * posts. Pages that already hold article details, and the sections already placed on them, take every other change.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { retiredArticleProblem } from '@agent/retired-articles';

/** A site with a dated article page, a News list on Home, and the installed News list's definition ID. */
function legacy() {
  let s: ProjectState = createStarterState('business', 'Riverside Market', false);
  const home = s.site.homePageId;
  s = applyOperations(s, [
    { type: 'page.create', pageId: 'pg_winter', title: 'Winter opening hours', starter: 'article', articleDate: '2026-11-14' },
    { type: 'node.insert', owner: { kind: 'page', id: home }, componentId: 'content.news', newNodeId: 'n_news' }
  ]).state;
  const news = (s.pages[home].nodes.n_news as InstanceNode).definitionId;
  return { s, home, news, text: s.pages[home].rootIds.find((id) => id !== 'n_news')! };
}

const refused = (s: ProjectState, op: EditOperation) => retiredArticleProblem(s, [op]);

describe('what the assistant may no longer do with dated articles (#2318)', () => {
  it('refuses the article starter and every article field, on a new page or an existing one', () => {
    const { s } = legacy();
    expect(refused(s, { type: 'page.create', title: 'Spring', starter: 'article' })).toMatch(/no longer made/);
    for (const field of [{ articleDate: '2027-03-02' }, { byline: 'Ana' }, { excerpt: 'Short.' }, { newsHidden: true }]) {
      expect(refused(s, { type: 'page.create', title: 'Spring', ...field }), JSON.stringify(field)).toMatch(/upsert_collection_entry/);
      expect(refused(s, { type: 'page.update', pageId: 'pg_winter', ...field }), JSON.stringify(field)).toMatch(/upsert_collection_entry/);
    }
    expect(refused(s, { type: 'page.update', pageId: 'pg_winter', article: false })).toMatch(/no longer changed/);
  });

  it('refuses placing or swapping to either retired section, by catalogue ID, definition ID, or both sent', () => {
    const { s, home, news, text } = legacy();
    const owner = { kind: 'page' as const, id: home };
    for (const componentId of ['content.news', 'content.article']) {
      expect(refused(s, { type: 'node.insert', owner, componentId }), componentId).toMatch(new RegExp(componentId.replace('.', '\\.')));
      expect(refused(s, { type: 'instance.swapComponent', owner, nodeId: text, componentId }), componentId).toMatch(/not placed/);
    }
    expect(refused(s, { type: 'node.insert', owner, definitionId: news })).toMatch(/content\.news/);
    // The definition is what the engine places: a harmless catalogue ID beside it changes nothing.
    expect(refused(s, { type: 'node.insert', owner, definitionId: news, componentId: 'content.text' })).toMatch(/content\.news/);
    expect(refused(s, { type: 'instance.swapComponent', owner, nodeId: text, definitionId: news })).toMatch(/content\.news/);
    // A retired design the theme ships but the project has not installed yet.
    expect(refused(s, { type: 'node.insert', owner, definitionId: 'foundation.content.article' })).toMatch(/content\.article/);
  });

  it('refuses a managed design that newly places a retired section, and keeps one that already did', () => {
    const { s, news } = legacy();
    const design = (definitionId?: string): EditOperation =>
      ({
        type: 'component.upsert',
        ...(definitionId ? { definitionId } : { newDefinitionId: 'project.news-band' }),
        name: 'News band',
        properties: {},
        nodes: [
          { kind: 'element', id: 'root', tag: 'section', children: ['list'] },
          { kind: 'instance', id: 'list', definitionId: news }
        ]
      }) as unknown as EditOperation;
    expect(refused(s, design())).toMatch(/content\.news/);
    // A design that already places it (made before #2318) is rebuilt without being refused.
    const kept = structuredClone(s);
    kept.components['project.news-band'] = {
      ...structuredClone(s.components[news]),
      id: 'project.news-band',
      componentId: 'project.news-band',
      owner: 'project',
      kind: 'managed',
      tree: { rootIds: ['root'], nodes: { root: { id: 'root', kind: 'element', tag: 'section', children: ['list'] }, list: { id: 'list', kind: 'instance', definitionId: news, props: {} } } }
    };
    expect(refused(kept, design('project.news-band'))).toBeNull();
    // A second placement beside the one it had is new.
    const twice = design('project.news-band') as unknown as { nodes: Array<Record<string, unknown>> };
    twice.nodes[0].children = ['list', 'more'];
    twice.nodes.push({ kind: 'instance', id: 'more', definitionId: news });
    expect(refused(kept, twice as unknown as EditOperation)).toMatch(/content\.news/);
  });

  it('leaves every other change to an article page and its sections, and the author’s own copy of a retired design', () => {
    const { s, home, news } = legacy();
    expect(refused(s, { type: 'page.update', pageId: 'pg_winter', title: 'Winter hours', description: 'When we open.' })).toBeNull();
    expect(refused(s, { type: 'page.duplicate', pageId: 'pg_winter' })).toBeNull();
    expect(refused(s, { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: 'n_news', prop: 'heading', value: 'Market news' } as EditOperation)).toBeNull();
    expect(refused(s, { type: 'node.insert', owner: { kind: 'page', id: home }, componentId: 'content.text' })).toBeNull();
    // Edit everywhere can make the design the project's own under the same contract: the author's to place.
    const forked = structuredClone(s);
    forked.components['project.my-news'] = { ...structuredClone(s.components[news]), id: 'project.my-news', owner: 'project' };
    expect(forked.components['project.my-news'].componentId).toBe('content.news');
    expect(refused(forked, { type: 'node.insert', owner: { kind: 'page', id: home }, definitionId: 'project.my-news' })).toBeNull();
  });
});
