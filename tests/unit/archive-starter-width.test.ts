/** Designing an index starts from entries held to the page width its heading sits in (#4229). */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { GraphNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ARCHIVE_LAYOUTS } from '@shared/archive-presets';

describe('starter index layout width', () => {
  it.each(ARCHIVE_LAYOUTS)('%s: the gutter is on the section, the page width on the row of entries', (layout) => {
    const ops = [
      { type: 'collection.create', collectionId: 'notes', name: 'Notes', kind: 'editorial', route: '/notes/' },
      { type: 'collection.update', collectionId: 'notes', archivePreset: { layout } },
      { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' }
    ] as unknown as EditOperation[];
    const s = applyOperations(createStarterState('business', 'Test Studio', false), ops).state;
    const tree = s.collections.notes.settings.archiveTemplate!;
    const node = (id: string) =>
      tree.nodes[id] as GraphNode & { name: string; children: string[]; styles: { base: Record<string, unknown> } };
    const section = node(tree.rootIds[0]);
    expect(section.name).toBe('Entries');
    expect(section.styles.base).toMatchObject({ paddingInline: { token: 'container.gutter' } });
    expect(section.styles.base.maxWidth).toBeUndefined();
    const row = node(section.children[0]);
    expect(row.styles.base).toMatchObject({ maxWidth: { token: 'container.content' }, marginInline: 'auto', width: 'fill' });
    expect(row.styles.base.paddingInline).toBeUndefined();
    expect(tree.nodes[row.children[0]].kind).toBe('repeat');
  });
});
