/** The header logo Site details links to (#3777): the shared header's placement with a Logo picture, in the page's language. */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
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
    const inRoots = (id: string, language: string) =>
      shownShellRoots(shell, language, 'en').some((root) => subtreeIds(shell, root).includes(id));
    const english = headerLogo(s)!;
    const french = headerLogo(s, 'fr')!;
    expect(french.id).not.toBe(english.id);
    expect(inRoots(french.id, 'fr')).toBe(true);
    expect(inRoots(english.id, 'en')).toBe(true);
    // A language with no header of its own shows the site language's.
    expect(headerLogo(s, 'de')?.id).toBe(english.id);
  });

  it('takes the shared header’s own logo over another component’s placed before it in the header', () => {
    const s = fresh();
    const header = headerLogo(s)!;
    const shell = s.site.shell.header;
    // A sponsor's logo, a component of its own with a top-level Logo picture, put first in the header.
    const sponsor = { ...structuredClone(s.components[header.definitionId]), id: 'cmp_sponsor', componentId: 'acme.sponsor' };
    delete sponsor.provenance;
    s.components.cmp_sponsor = sponsor;
    shell.nodes.sponsor = { ...structuredClone(header), id: 'sponsor', definitionId: 'cmp_sponsor' };
    shell.rootIds = ['sponsor', ...shell.rootIds];
    expect(headerLogo(s)?.id).toBe(header.id);
    // So does a copy of the shared header made unique, known by where it came from.
    const own = s.components[header.definitionId];
    own.provenance = { ...own.provenance, componentId: 'shell.header' };
    own.componentId = 'site.my-header';
    expect(headerLogo(s)?.id).toBe(header.id);
    // A header made of other components still has its logo found.
    shell.rootIds = ['sponsor'];
    expect(headerLogo(s)?.id).toBe('sponsor');
  });

  it('finds none in a header whose components have no Logo picture', () => {
    const s = fresh();
    const node = headerLogo(s)!;
    delete s.components[node.definitionId].properties.logo;
    expect(headerLogo(s)).toBeNull();
  });
});
