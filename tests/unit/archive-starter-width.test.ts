/** Designing an index starts from an Entries section held to the page width its heading sits in (#4229). */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

describe('starter index layout width', () => {
  it.each(['list', 'grid', 'masonry', 'featured'] as const)('holds the %s Entries section to the page width', (layout) => {
    let s = createStarterState('business', 'Test Studio', false);
    const ops = [
      { type: 'collection.create', collectionId: 'notes', name: 'Notes', kind: 'editorial', route: '/notes/' },
      { type: 'collection.update', collectionId: 'notes', archiveLayout: layout },
      { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' }
    ] as unknown as EditOperation[];
    s = applyOperations(s, ops).state;
    const tree = s.collections.notes.settings.archiveTemplate!;
    const section = tree.nodes[tree.rootIds[0]] as { name: string; styles: { base: Record<string, unknown> } };
    expect(section.name).toBe('Entries');
    expect(section.styles.base).toMatchObject({
      paddingInline: { token: 'container.gutter' },
      maxWidth: { token: 'container.content' },
      marginInline: 'auto',
      width: 'fill'
    });
  });
});
