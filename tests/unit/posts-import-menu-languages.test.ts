/**
 * A WordPress site's menus put in each language's own header or footer (#6312): which languages a review offers each menu
 * for, the language its links are in, and what the import then leaves in the project, a language left without a menu
 * showing the shared one. The museum has no posts: its pages' languages are enough.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { shellLanguages } from '@shared/shell-languages';
import { shellMenu, shellMenus } from '@engine/tree';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { menuOperations, type MenuOffer, type MenuPart, type MenuRows } from '../../src/main/posts-import/menus';
import { checkPlan, planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { folderLookup } from '../../src/main/posts-import/pictures';
import { wordpressSource } from '../../src/main/posts-import/wordpress-source';
import { readWxr } from '../../src/main/posts-import/wxr';
import { MUSEUM_MENUS, museumExport } from './fixtures/posts-import/polylang-menus';

const pagesOf = (state: ProjectState) => Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));
const sourceOf = (state: ProjectState, xml: string) =>
  wordpressSource(readWxr(xml, 'export.xml'), {
    label: 'export.xml',
    pictures: folderLookup('/nowhere', '/nowhere'),
    pages: pagesOf(state),
    withPages: true,
    readFrom: 'export'
  });
const museum = () => createStarterState('business', 'Museum', false);

async function reviewed(state: ProjectState, menus = MUSEUM_MENUS) {
  const plan = planPostImport(state, await sourceOf(state, museumExport(menus)), '2026-12-15', { frontPage: 'replace' });
  expect(plan.problems).toEqual([]);
  return { plan, offers: checkPlan(state, plan) };
}

/** Import as the commit does, each menu in the place named for it. */
function commit(
  state: ProjectState,
  { plan, offers }: Awaited<ReturnType<typeof reviewed>>,
  places: Array<[menu: number, part: MenuPart, language?: string]>
) {
  const rows = (o: MenuOffer, part: MenuPart, language?: string): MenuRows => (language ? o.rows.languages![language] : o.rows)[part]!;
  const ops = [
    ...planOperations(selectPlan(plan, 'skip'), new Map()),
    ...menuOperations(
      state,
      places.map(([i, part, language]) => ({ part, rows: rows(offers[i], part, language) }))
    )
  ];
  for (const op of ops) expect(validateOperation(op)).toMatchObject({ ok: true });
  return applyOperations(state, ops).state;
}

const shown = (s: ProjectState, part: MenuPart, language: string) =>
  (shellMenu(s, part, language)!.node.props.links as Array<{ label: string; link: { target: string } }>).map((l) => [
    l.label,
    s.pages[l.link.target]?.route
  ]);

describe('a menu for each language of a site (#6312)', () => {
  it('offers each menu for each other language, starting at the one its links are in', async () => {
    const { offers } = await reviewed(museum());
    expect(offers.map((o) => [o.preview.name, o.preview.language])).toEqual([
      ['Primary', undefined],
      ['Principal', 'fr-FR'],
      ['القائمة', 'ar']
    ]);
    expect(offers[1].preview.header).toEqual({ links: 5 });
    // The old site's English is “en-US” where the project's is “en”: its menu starts on the shared header all the same.
    expect(offers[1].preview.languages).toEqual([
      { language: 'en-US', header: { links: 5, creates: true }, footer: { links: 5, creates: true } },
      { language: 'fr-FR', header: { links: 5, creates: true }, footer: { links: 5, creates: true } },
      { language: 'ar', header: { links: 5, creates: true }, footer: { links: 5, creates: true } }
    ]);
  });

  it('gives each language its own header with its own links, and leaves the footer shared', async () => {
    const state = museum();
    const after = commit(state, await reviewed(state), [
      [0, 'header'],
      [1, 'header', 'fr-FR'],
      [2, 'header', 'ar']
    ]);
    expect(shellLanguages(after.site.shell.header)).toEqual(['ar', 'fr-fr']);
    expect(shown(after, 'header', 'en-US').map(([label]) => label)).toEqual(['Home', 'Visit', 'Collection', 'Tours', 'Museum shop']);
    expect(shown(after, 'header', 'fr-FR')).toEqual([
      ['Accueil', '/fr/'],
      ['Visiter', '/fr/visiter/'],
      ['Les collections', '/fr/collections/'],
      ['Visites guidées', '/fr/visites/'],
      ['Boutique', '/fr/boutique/']
    ]);
    // Arabic has no Tours, as the old site had none there.
    expect(shown(after, 'header', 'ar')).toEqual([
      ['الرئيسية', '/ar/'],
      ['زيارة', '/ar/ziyara/'],
      ['المجموعة', '/ar/majmua/'],
      ['المتجر', '/ar/matjar/']
    ]);
    expect(shellLanguages(after.site.shell.footer)).toEqual([]);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('makes every copy before any menu’s links, so each is of the header its menu was checked against', async () => {
    const state = museum();
    const { offers } = await reviewed(state);
    const { header, languages } = offers[0].rows;
    const ops = menuOperations(
      state,
      [header!, languages!['fr-FR'].header!, languages!.ar.header!].map((rows) => ({ part: 'header', rows }))
    );
    const order = ops.map((o) => o.type).filter((t) => t !== 'site.update');
    expect(order).toEqual(['shell.localize', 'shell.localize', ...order.slice(2).map(() => 'instance.setProp')]);
    expect(order).toHaveLength(5);
  });

  it('shows the shared header in a language given no menu, and keeps the site’s own where none is shared', async () => {
    const state = museum();
    const review = await reviewed(state);
    const shared = commit(state, review, [
      [0, 'header'],
      [1, 'header', 'fr-FR']
    ]);
    expect(shown(shared, 'header', 'ar')).toEqual(shown(shared, 'header', 'en-US'));
    const alone = commit(state, review, [[1, 'footer', 'fr-FR']]);
    expect(shown(alone, 'footer', 'fr-FR')).toHaveLength(5);
    expect(shellMenu(alone, 'footer')!.node.props.links).toEqual(shellMenu(state, 'footer')!.node.props.links);
  });

  it('replaces the links of the version a language already has, on importing again', async () => {
    const state = museum();
    const first = commit(state, await reviewed(state), [[1, 'header', 'fr-FR']]);
    const review = await reviewed(first);
    expect(review.offers[1].preview.languages!.find((l) => l.language === 'fr-FR')!.header).toEqual({ links: 5 });
    const again = commit(first, review, [[0, 'header', 'fr-FR']]);
    expect(shellLanguages(again.site.shell.header)).toEqual(['fr-fr']);
    expect(shellMenus(again, 'header').find((m) => m.language)!.node.id).toBe(shellMenus(first, 'header').find((m) => m.language)!.node.id);
    expect(shown(again, 'header', 'fr-FR').map(([label]) => label)).toContain('Tours');
  });

  it('takes a language’s own version where the shared header is locked, and says why the shared one can’t', async () => {
    const state = museum();
    const first = commit(state, await reviewed(state), [[1, 'header', 'fr-FR']]);
    const shared = shellMenus(first, 'header').find((m) => !m.language)!.node;
    const locked = structuredClone(first);
    (locked.site.shell.header.nodes[shared.id] as InstanceNode).locked = true;
    const { offers } = await reviewed(locked);
    const { header, languages } = offers[1].preview;
    expect(header).toEqual({ refused: 'The header’s menu is locked.' });
    expect(languages!.find((l) => l.language === 'fr-FR')!.header).toEqual({ links: 5 });
    // Arabic has none of its own yet: a copy of the locked one is locked too.
    expect(languages!.find((l) => l.language === 'ar')!.header).toEqual({ refused: 'The Arabic header’s menu is locked.' });
  });

  it('starts each of two menus in different forms of the site’s language at its own', async () => {
    const state = museum();
    const source = await sourceOf(state, museumExport().replace('s:5:"fr_FR"', 's:5:"en_GB"'));
    const offers = checkPlan(state, planPostImport(state, source, '2026-12-15', { frontPage: 'replace', translations: false }));
    expect(offers.map((o) => o.preview.language)).toEqual(['en-US', 'en-GB', 'ar']);
  });

  it('offers no language for a site in one language, and none for a menu whose links are in two evenly', async () => {
    const state = museum();
    const mixed = [{ id: 43, slug: 'mixed', name: 'Mixed', pages: [11, 14, 12, 15] }];
    expect((await reviewed(state, mixed)).offers[0].preview.language).toBeUndefined();
    const own = createStarterState('business', 'Museum', false);
    const source = await sourceOf(own, museumExport().replace(/<category domain="language"[^>]*>.*?<\/category>/g, ''));
    const [menu] = checkPlan(own, planPostImport(own, source, '2026-12-15', { frontPage: 'replace' }));
    expect(menu.preview).not.toHaveProperty('languages');
    expect(menu.rows).not.toHaveProperty('languages');
  });
});

describe('naming the copies a language’s own header is made of', () => {
  const localize = (newNodeIds?: string[]): EditOperation => ({
    type: 'shell.localize',
    part: 'header',
    language: 'fr',
    ...(newNodeIds ? { newNodeIds } : {})
  });
  const french = () => {
    const s = museum();
    return applyOperations(s, [{ type: 'page.create', title: 'Accueil', route: '/fr/', language: 'fr' } as EditOperation]).state;
  };

  it('gives each top-level node’s copy the ID named for it, and refuses IDs that are too few, repeated or taken', () => {
    const s = french();
    const roots = s.site.shell.header.rootIds;
    const ids = roots.map((_, i) => `n_named${i}`);
    const after = applyOperations(s, [localize(ids)]).state.site.shell.header;
    expect(after.rootIds).toEqual([...roots, ...ids]);
    expect(ids.map((id) => after.nodes[id].language)).toEqual(ids.map(() => 'fr'));
    expect(() => applyOperations(s, [localize([])])).toThrow(/node ID/);
    expect(() => applyOperations(s, [localize([...ids, ids[0]])])).toThrow(/node ID/);
    expect(() => applyOperations(s, [localize(roots)])).toThrow(/already exists/);
    const { header } = s.site.shell;
    header.nodes.n_second = { ...structuredClone(header.nodes[roots[0]]), id: 'n_second' };
    header.rootIds.push('n_second');
    expect(applyOperations(s, [localize(['n_one1', 'n_two2'])]).state.site.shell.header.rootIds).toHaveLength(4);
    expect(() => applyOperations(s, [localize(['n_one1', 'n_one1'])])).toThrow();
  });
});
