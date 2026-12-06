/** The header logo Site details links to (#3777): the shared header's placement with a Logo picture, in the page's language. */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { headerLogo, subtreeIds } from '@engine/tree';
import { shownShellRoots } from '@shared/shell-languages';

const fresh = () => createStarterState('business', 'Test Studio', false);

describe('headerLogo', () => {
  it('finds the shared header’s placement whose component has a Logo picture, set or not', () => {
    const s = fresh();
    const node = headerLogo(s);
    expect(node).not.toBeNull();
    expect(Object.hasOwn(s.site.shell.header.nodes, node!.id)).toBe(true);
    expect(s.components[node!.definitionId].properties.logo).toMatchObject({ type: 'image' });
  });

  it('finds the logo of the header a page in a language shows, not the site language’s header first in the tree', () => {
    const s = applyOperations(fresh(), [
      { type: 'page.create', pageId: 'pg_fr', title: 'Équipe', language: 'fr' },
      { type: 'shell.localize', part: 'header', language: 'fr' }
    ]).state;
    const shell = s.site.shell.header;
    const inRoots = (id: string, language: string) => shownShellRoots(shell, language, 'en').some((root) => subtreeIds(shell, root).includes(id));
    const english = headerLogo(s)!;
    const french = headerLogo(s, 'fr')!;
    expect(french.id).not.toBe(english.id);
    expect(inRoots(french.id, 'fr')).toBe(true);
    expect(inRoots(english.id, 'en')).toBe(true);
    // A language with no header of its own shows the site language's.
    expect(headerLogo(s, 'de')?.id).toBe(english.id);
  });

  it('finds none in a header whose components have no Logo picture', () => {
    const s = fresh();
    const node = headerLogo(s)!;
    delete s.components[node.definitionId].properties.logo;
    expect(headerLogo(s)).toBeNull();
  });
});
