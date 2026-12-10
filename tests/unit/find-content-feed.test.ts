import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { renderedContent } from '@generator/checks';
import { findContent } from '@shared/find-content';
import { applyOperations } from '@pipeline/apply';
import type { InstanceNode, ProjectState } from '@shared/types';
import { P } from '@catalogue/dsl';
import { projectDesign } from './fixtures/packs';

/** The Journal starter, whose Home shows its posts through Foundation's Posts section, an entry feed (#5299). */
const journal = () => createStarterState('journal', 'Harbor Studio', false);
const home = (s: ProjectState) => s.pages[s.site.homePageId];

/**
 * A design built in the editor with an entry feed of its own, handed whole to Foundation's Features grid inside it (an
 * ordinary list there), placed on Home.
 */
function withFedGrid(start: ProjectState): ProjectState {
  const placed = applyOperations(start, [
    { type: 'node.insert', owner: { kind: 'page', id: start.site.homePageId }, parentId: null, componentId: 'features.grid' }
  ]).state;
  const s = structuredClone(placed);
  const grid = Object.values(s.components).find((d) => d.owner === 'theme' && d.componentId === 'features.grid')!;
  const posts = { ...P.list('Posts', 'Post', { title: P.str('Title', '') }, []), feed: 'entries' as const };
  const def = projectDesign(s, {
    componentId: 'project.fed',
    name: 'Fed',
    properties: { posts },
    parts: { root: { nodeId: 'root', label: 'Fed' } },
    build: (b) => b.el('root', 'section', { name: 'Fed' }, [])
  });
  def.tree!.nodes.inner = { id: 'inner', kind: 'instance', definitionId: grid.id, props: { items: { $prop: 'posts' } } } as InstanceNode;
  (def.tree!.nodes.root as { children: string[] }).children.push('inner');
  return applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, parentId: null, definitionId: def.id }])
    .state;
}

describe('Find and replace on a page that lists a collection’s entries (#5299)', () => {
  it('counts an entry feed’s rows as the entries’ words, not the section design’s', () => {
    const s = journal();
    const rows = renderedContent(s, home(s)).filter((c) => typeof c.value === 'string' && /kitchen/i.test(c.value));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((c) => c.computed && !c.source)).toBe(true);
  });

  it('finds words only a post holds in the post alone, with no locked match on the page listing it', () => {
    const s = journal();
    const post = Object.values(s.collections.journal.entries).find((e) => /plan a kitchen/.test(e.title))!;
    const found = findContent(s, 'kitchen');
    expect(found.filter((m) => m.field.owner.kind !== 'entry')).toEqual([]);
    expect(found.map((m) => m.field.entry?.field)).toEqual(['title', 'body', 'body']);
    expect(found.every((m) => m.field.entry?.entryId === post.id && !m.blocked)).toBe(true);
  });

  it('still finds the Posts section’s own heading on the page, changed there', () => {
    const s = journal();
    const found = findContent(s, 'Latest from the journal');
    expect(found.map((m) => [m.field.where, m.field.section, m.field.label, m.blocked])).toEqual([['Home', 'Posts', 'Heading', undefined]]);
  });

  it('counts a design’s own entry feed handed to a section inside it as the entries’ words', () => {
    const s = withFedGrid(journal());
    const rows = renderedContent(s, home(s)).filter((c) => typeof c.value === 'string' && /plan a kitchen/.test(c.value));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((c) => c.computed && !c.source)).toBe(true);
    const found = findContent(s, 'plan a kitchen');
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter((m) => m.field.owner.kind !== 'entry')).toEqual([]);
  });
});
