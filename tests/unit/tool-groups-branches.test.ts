/**
 * The edit groups a request's named design branches open (#5178): read from what each branch's design changed, never
 * from the request's words.
 */
import { describe, expect, it } from 'vitest';
import type { DesignDiff, DesignDiffResult } from '@shared/design-diff';
import { groupsForBranches } from '@agent/tool-groups';

const changed = (counts: Partial<DesignDiff['counts']>, definitions = 0): DesignDiffResult =>
  ({
    ok: true,
    diff: {
      counts: { color: 0, typography: 0, spacing: 0, shape: 0, pages: 0, sections: 0, components: definitions, ...counts },
      definitions: Array.from({ length: definitions }, (_, i) => ({ id: `d${i}`, name: `D${i}`, change: 'modified' })),
      tokens: { color: [], typography: [], spacing: [], shape: [] },
      pages: []
    },
    swatches: { colors: [], fonts: [], counts: {} }
  }) as unknown as DesignDiffResult;

describe('groupsForBranches', () => {
  it('opens blocks in sections for a branch that changed its sections or what is placed in them', () => {
    expect(groupsForBranches([changed({ sections: 2 })])).toEqual(['section_blocks']);
    expect(groupsForBranches([changed({ components: 1 })])).toEqual(['section_blocks']);
  });

  it('opens the component tool for a branch that changed a component’s design, and nothing more for that alone', () => {
    expect(groupsForBranches([changed({}, 1)])).toEqual(['components']);
    expect(groupsForBranches([changed({ sections: 1 }), changed({}, 2)])).toEqual(['components', 'section_blocks']);
  });

  it('opens nothing for tokens and pages, which every run that may change them has tools for, or a branch not compared', () => {
    expect(groupsForBranches([changed({ color: 3, typography: 2, pages: 1 })])).toEqual([]);
    expect(groupsForBranches([null, undefined, { ok: false, unavailable: 'state-missing' }])).toEqual([]);
  });
});
