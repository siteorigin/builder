/**
 * The assistant makes no dated article page (#2318): news is posts. Pages that already hold article details take
 * every other change.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { retiredArticleProblem } from '@agent/retired-articles';

/** A site with a dated article page. */
function legacy() {
  let s: ProjectState = createStarterState('business', 'Riverside Market', false);
  const home = s.site.homePageId;
  s = applyOperations(s, [{ type: 'page.create', pageId: 'pg_winter', title: 'Winter opening hours', articleDate: '2026-11-14' }]).state;
  return { s, home };
}

const refused = (op: EditOperation) => retiredArticleProblem([op]);

describe('what the assistant may no longer do with dated articles (#2318)', () => {
  it('refuses every article field, on a new page or an existing one', () => {
    for (const field of [{ articleDate: '2027-03-02' }, { byline: 'Ana' }, { excerpt: 'Short.' }, { newsHidden: true }]) {
      expect(refused({ type: 'page.create', title: 'Spring', ...field }), JSON.stringify(field)).toMatch(/no longer made.*upsert_collection_entry/);
      expect(refused({ type: 'page.update', pageId: 'pg_winter', ...field }), JSON.stringify(field)).toMatch(/upsert_collection_entry/);
    }
    expect(refused({ type: 'page.update', pageId: 'pg_winter', article: false })).toMatch(/no longer changed/);
  });

  it('leaves every other change to an article page and the sections on it', () => {
    const { s, home } = legacy();
    expect(refused({ type: 'page.update', pageId: 'pg_winter', title: 'Winter hours', description: 'When we open.' })).toBeNull();
    expect(refused({ type: 'page.duplicate', pageId: 'pg_winter' })).toBeNull();
    expect(refused({ type: 'page.create', title: 'Spring', starter: 'intro' })).toBeNull();
    expect(refused({ type: 'node.insert', owner: { kind: 'page', id: 'pg_winter' }, componentId: 'content.text' })).toBeNull();
    // The engine still takes them all.
    expect(() => applyOperations(s, [{ type: 'page.update', pageId: 'pg_winter', title: 'Winter hours' }, { type: 'node.insert', owner: { kind: 'page', id: home }, componentId: 'content.text' }])).not.toThrow();
  });
});
