import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { publicationPlan } from '@generator/checks';
import { pageLinkUses } from '@engine/page-links';
import { draftBlockers } from '../../src/renderer/src/lib/draft-page';

const fresh = () => createStarterState('business', 'Test Studio', false);

/** The first page of the starter that the website links to from elsewhere. */
function linkedPage() {
  const s = fresh();
  const id = s.site.pageOrder.find((p) => p !== s.site.homePageId && pageLinkUses(s, p).length > 0)!;
  return { s, id };
}

const drafted = (s: ReturnType<typeof fresh>, pageId: string) => applyOperations(s, [{ type: 'page.update', pageId, draft: true }]).state;

describe('links that would stop the export once a page is a draft (#6500)', () => {
  it('are exactly what the export reports after the change, and the project is left as it was', () => {
    const { s, id } = linkedPage();
    const before = structuredClone(s);
    const found = draftBlockers(s, id);
    expect(found.length).toBeGreaterThan(0);
    expect(found).toEqual(publicationPlan(drafted(s, id)).draftLinks);
    expect(s).toEqual(before);
  });

  it('are none for a page nothing links to', () => {
    const s = applyOperations(fresh(), [{ type: 'page.create', pageId: 'pg_alone001', title: 'Alone' }]).state;
    expect(draftBlockers(s, 'pg_alone001')).toEqual([]);
  });

  it('leave out links that only other drafts hold', () => {
    let s = applyOperations(fresh(), [
      { type: 'page.create', pageId: 'pg_alone001', title: 'Alone' },
      { type: 'page.create', pageId: 'pg_linker01', title: 'Linker' }
    ]).state;
    s = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: 'pg_linker01' }, newNodeId: 'n_link0001', primitive: 'button', text: 'Read more' },
      {
        type: 'node.setContent',
        owner: { kind: 'page', id: 'pg_linker01' },
        nodeId: 'n_link0001',
        field: 'link',
        value: { type: 'page', target: 'pg_alone001' }
      }
    ]).state;
    expect(draftBlockers(s, 'pg_alone001')).toHaveLength(1);
    expect(draftBlockers(drafted(s, 'pg_linker01'), 'pg_alone001')).toEqual([]);
  });

  it('are none for Home, a draft, a missing page or a site that shows a holding page', () => {
    const { s, id } = linkedPage();
    expect(draftBlockers(s, s.site.homePageId)).toEqual([]);
    expect(draftBlockers(drafted(s, id), id)).toEqual([]);
    expect(draftBlockers(s, 'pg_missing')).toEqual([]);
    expect(draftBlockers({ ...s, site: { ...s.site, visibility: 'maintenance' as const } }, id)).toEqual([]);
  });
});
