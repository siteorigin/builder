/**
 * The shared footer keeps up with the site (#1882): a page or collection added to the site's menus joins the footer's
 * links as well as the header's, and the footer's tagline follows the site's description while it says it.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, LinkValue, ProjectState } from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { homeIsOnlyPage } from '@engine/home-link';
import { shellMenu } from '@engine/tree';
import { followNote, followsSiteDescription, siteDescriptionNote } from '@shared/site-name';
import { visibleReach } from '@agent/preview-check';
import { pagesTouched } from '@agent/report';
import { pageSharing } from '@shared/sharing';

const apply = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops);
const run = (s: ProjectState, ...ops: EditOperation[]) => apply(s, ...ops).state;
type Row = { id: string; label: string; link: LinkValue; sub?: boolean };
const links = (s: ProjectState, part: 'header' | 'footer') => {
  const menu = shellMenu(s, part)!;
  return (menu.node.props.links ?? menu.schema.default) as Row[];
};
const labels = (s: ProjectState, part: 'header' | 'footer') => links(s, part).map((l) => l.label);
const footer = (s: ProjectState) => s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
const setFooterLinks = (s: ProjectState, value: unknown) =>
  run(s, {
    type: 'instance.setProp',
    owner: { kind: 'shell', id: 'footer' },
    nodeId: footer(s).id,
    prop: 'links',
    value: value as LinkValue[]
  });

describe('pages and collections added to the site menus', () => {
  it('fills a Blank site’s footer links as its header menu fills, the blog’s link included', () => {
    let s = createStarterState('blank', 'Harbour Bakery', false);
    // One page has no menu to itself (#6866); the first page added brings Home's link with its own.
    expect(labels(s, 'header')).toEqual([]);
    expect(labels(s, 'footer')).toEqual([]);
    const about = apply(s, { type: 'page.create', title: 'About', addToNavigation: true });
    expect(about.results[0]).toMatchObject({ addedToNavigation: true, addedToFooter: true });
    s = run(about.state, { type: 'page.create', title: 'Contact', addToNavigation: true });
    const made = apply(s, { type: 'collection.create', collectionId: 'posts', addToNavigation: true });
    expect(made.results[0]).toMatchObject({ addedToNavigation: true, addedToFooter: true });
    s = made.state;
    expect(labels(s, 'header')).toEqual(['Home', 'About', 'Contact', 'Blog']);
    expect(labels(s, 'footer')).toEqual(['Home', 'About', 'Contact', 'Blog']);
    for (const part of ['header', 'footer'] as const)
      expect(
        links(s, part)
          .map((l) => l.link.target)
          .slice(0, 2)
      ).toEqual([s.site.homePageId, about.results[0].pageId]);
    const row = links(s, 'footer')[1];
    expect(row.link).toEqual({ type: 'page', target: about.results[0].pageId });
    expect(row.sub).not.toBe(true);
    expect(links(s, 'footer')[3].link).toEqual({ type: 'collection', target: 'posts' });
    // Each row is the footer's own, with an ID of its own.
    expect(new Set(links(s, 'footer').map((l) => l.id)).size).toBe(4);
  });

  it('brings Home’s link into an empty menu with the first new page or collection, and only into the menus it joins (#6866)', () => {
    const s = createStarterState('blank', 'Harbour Bakery', false);
    const home = { label: 'Home', link: { type: 'page', target: s.site.homePageId } };
    const blog = run(s, { type: 'collection.create', collectionId: 'posts', addToNavigation: true });
    for (const part of ['header', 'footer'] as const) {
      expect(labels(blog, part)).toEqual(['Home', 'Blog']);
      expect(links(blog, part)[0]).toMatchObject(home);
      expect(links(blog, part)[1].link).toEqual({ type: 'collection', target: 'posts' });
    }
    const terms = run(s, { type: 'page.create', title: 'Terms', addToFooter: true });
    expect(labels(terms, 'footer')).toEqual(['Home', 'Terms']);
    expect(labels(terms, 'header')).toEqual([]);
    // Home goes in as its menus name it.
    const named = run(s, { type: 'page.update', pageId: s.site.homePageId, navLabel: 'Start' });
    expect(labels(run(named, { type: 'page.create', title: 'Prices', addToNavigation: true }), 'header')).toEqual(['Start', 'Prices']);
    // A page's link to a menu that follows the pages goes after Home's too.
    const follows = run(s, { type: 'site.update', headerMenuOrder: 'follow' });
    expect(labels(run(follows, { type: 'page.create', title: 'Prices', addToNavigation: true }), 'header')).toEqual(['Home', 'Prices']);
  });

  it('leaves Home’s link out where it would stand alone, where it isn’t asked for, and where it doesn’t fit (#6866)', () => {
    const s = createStarterState('blank', 'Harbour Bakery', false);
    // The website leaves out a draft's link, so Home's would be the only one there.
    expect(labels(run(s, { type: 'page.create', title: 'Prices', draft: true, addToNavigation: true }), 'header')).toEqual(['Prices']);
    // A page in another language than Home's.
    expect(labels(run(s, { type: 'page.create', title: 'Precios', language: 'es', addToNavigation: true }), 'header')).toEqual(['Precios']);
    // A page the author adds to the menu later goes in alone.
    const made = apply(s, { type: 'page.create', title: 'Prices' });
    const pageId = made.results[0].pageId as string;
    expect(labels(run(made.state, { type: 'page.setHeaderMenu', pageId, inMenu: true }), 'header')).toEqual(['Prices']);
    // A link the author put there keeps the menu theirs.
    const booking = setFooterLinks(s, [{ label: 'Book', link: { type: 'url', target: 'https://example.com/book' } }]);
    expect(labels(run(booking, { type: 'page.create', title: 'Prices', addToNavigation: true }), 'footer')).toEqual(['Book', 'Prices']);
    // A menu whose rows can't hold Home's name takes the new page's link alone.
    const short = structuredClone(run(s, { type: 'page.update', pageId: s.site.homePageId, navLabel: 'Welcome aboard' }));
    const rows = short.components[footer(short).definitionId].properties.links as unknown as { fields: { label: { maxLength?: number } } };
    rows.fields.label.maxLength = 8;
    expect(labels(run(short, { type: 'page.create', title: 'Prices', addToNavigation: true }), 'footer')).toEqual(['Prices']);
    // A header that shows one link at its top level.
    const bar = structuredClone(s);
    const header = bar.site.shell.header.nodes[bar.site.shell.header.rootIds[0]] as InstanceNode;
    (bar.components[header.definitionId].properties.links as { maxTopLevel?: number }).maxTopLevel = 1;
    expect(labels(run(bar, { type: 'page.create', title: 'Prices', addToNavigation: true }), 'header')).toEqual(['Prices']);
    // A menu with room for one link takes the new page's.
    const small = structuredClone(s);
    const menu = small.components[footer(small).definitionId].properties.links as { max?: number };
    menu.max = 1;
    expect(labels(run(small, { type: 'page.create', title: 'Prices', addToNavigation: true }), 'footer')).toEqual(['Prices']);
  });

  it('knows when the website has nothing but Home to link to (#6866)', () => {
    const s = createStarterState('blank', 'Harbour Bakery', false);
    expect(homeIsOnlyPage(s)).toBe(true);
    expect(homeIsOnlyPage(run(s, { type: 'page.create', title: 'Prices', draft: true }))).toBe(true);
    expect(homeIsOnlyPage(run(s, { type: 'page.create', title: 'Prices' }))).toBe(false);
    const made = run(s, { type: 'collection.create', collectionId: 'posts' });
    expect(homeIsOnlyPage(made)).toBe(false);
    // Posts with pages of their own count without an index; with none published, Home is all there is.
    const unlisted = run(made, { type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } });
    expect(homeIsOnlyPage(unlisted)).toBe(true);
    const post = run(unlisted, { type: 'entry.create', collectionId: 'posts', title: 'Opening day', draft: false });
    expect(homeIsOnlyPage(post)).toBe(false);
  });

  it('adds a new page’s link once, in the footer column asked for, and leaves the rest alone (#6435)', () => {
    const start = createStarterState('business', 'Riverside Studio', false);
    const s = setFooterLinks(
      start,
      links(start, 'footer').map((l, i) => ({ ...l, column: String(i + 1) }))
    );
    const op = { type: 'page.create', title: 'Candidate support', addToFooter: true, footerColumn: '2' } as const;
    expect(validateOperation(op)).toMatchObject({ ok: true, op });
    const made = apply(s, op);
    expect(made.results[0]).toMatchObject({ addedToFooter: true });
    expect(links(made.state, 'footer').slice(0, -1)).toEqual(links(s, 'footer'));
    expect(links(made.state, 'footer').at(-1)).toMatchObject({
      label: 'Candidate support',
      link: { type: 'page', target: made.results[0].pageId },
      column: '2'
    });
    expect(links(made.state, 'header')).toEqual(links(s, 'header'));
    // A column with no links yet can be started on purpose.
    expect(links(run(s, { ...op, footerColumn: '4' }), 'footer').at(-1)).toMatchObject({ column: '4' });
    expect(() => apply(s, { ...op, footerColumn: '9' })).toThrow('The footer’s links have no column "9".');
  });

  it('adds a page to the footer links only, or to the header menu only, as asked (#4086)', () => {
    const s = createStarterState('business', 'Riverside Studio', false);
    const privacy = apply(s, { type: 'page.create', title: 'Privacy Policy', addToFooter: true });
    expect(privacy.results[0]).toMatchObject({ addedToFooter: true });
    expect(privacy.results[0]).not.toHaveProperty('addedToNavigation');
    expect(labels(privacy.state, 'footer')).toEqual(['Home', 'About', 'Contact', 'Privacy Policy']);
    expect(links(privacy.state, 'header')).toEqual(links(s, 'header'));

    const services = apply(s, { type: 'page.create', title: 'Services', addToNavigation: true, addToFooter: false });
    expect(services.results[0]).toMatchObject({ addedToNavigation: true });
    expect(services.results[0]).not.toHaveProperty('addedToFooter');
    expect(labels(services.state, 'header')).toContain('Services');
    expect(links(services.state, 'footer')).toEqual(links(s, 'footer'));

    // Either value passes the check every edit goes through before it is applied.
    for (const addToFooter of [true, false]) {
      const op = { type: 'page.create', title: 'Terms', addToFooter };
      expect(validateOperation(op)).toMatchObject({ ok: true, op: { addToFooter } });
    }
  });

  it('puts a page inside another in no footer list, even when the footer is asked for', () => {
    const s = createStarterState('business', 'Riverside Studio', false);
    const r = apply(s, { type: 'page.create', title: 'Team', route: '/about/team/', addToFooter: true });
    expect(r.results[0]).not.toHaveProperty('addedToFooter');
    expect(r.results[0]).not.toHaveProperty('addedToNavigation');
    expect(links(r.state, 'footer')).toEqual(links(s, 'footer'));
    expect(links(r.state, 'header')).toEqual(links(s, 'header'));
  });

  it('keeps the footer as it is when the page or collection is not added to the menus', () => {
    const s = createStarterState('blank', 'Harbour Bakery', false);
    const page = apply(s, { type: 'page.create', title: 'About' });
    expect(page.results[0]).not.toHaveProperty('addedToFooter');
    const blog = apply(page.state, { type: 'collection.create', collectionId: 'posts' });
    expect(blog.results[0]).not.toHaveProperty('addedToFooter');
    expect(links(blog.state, 'footer')).toEqual(links(s, 'footer'));
  });

  it('keeps the footer’s own links, and its order, and adds the new one after them', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    const [home, , contact] = links(s, 'footer');
    s = setFooterLinks(s, [contact, { label: 'Privacy', link: { type: 'url', target: 'https://example.com/privacy' } }, home]);
    const before = links(s, 'footer');
    s = run(s, { type: 'page.create', title: 'Services', addToNavigation: true });
    expect(labels(s, 'footer')).toEqual(['Contact', 'Privacy', 'Home', 'Services']);
    expect(links(s, 'footer').slice(0, 3)).toEqual(before);
  });

  it('leaves a page inside another out of the footer, which lists the top level, and says nothing about it', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    const about = s.site.pageOrder.find((id) => s.pages[id].title === 'About')!;
    const r = apply(s, { type: 'page.create', title: 'Team', route: '/about/team/', addToNavigation: true });
    expect(r.results[0]).toMatchObject({ addedToNavigation: true });
    expect(r.results[0]).not.toHaveProperty('addedToFooter');
    s = r.state;
    expect(labels(s, 'footer')).toEqual(['Home', 'About', 'Contact']);
    // The header takes it under About's link, as before.
    expect(links(s, 'header').find((l) => l.label === 'Team')).toMatchObject({ sub: true });
    expect(links(s, 'header').findIndex((l) => l.label === 'Team')).toBe(
      links(s, 'header').findIndex((l) => (l.link as { target?: string }).target === about) + 1
    );
  });

  it('adds the link to the footer when the header menu is full, and to neither menu the other can’t take', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    const header = shellMenu(s, 'header')!;
    const max = header.schema.max!;
    expect(max).toBeGreaterThan(0);
    const home = links(s, 'header')[0];
    // Full at both levels: as many top-level links as the bar shows (#1931), the rest in their submenus.
    const top = header.schema.maxTopLevel ?? max;
    const full = Array.from({ length: max }, (_, i) => ({ label: `Link ${i + 1}`, link: home.link, sub: i % Math.ceil(max / top) !== 0 }));
    s = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId: header.node.id,
      prop: 'links',
      value: full as never
    });
    const page = apply(s, { type: 'page.create', title: 'Services', addToNavigation: true });
    expect(page.results[0]).toMatchObject({ addedToNavigation: false, addedToFooter: true });
    expect(labels(page.state, 'header')).toHaveLength(max);
    expect(labels(page.state, 'footer')).toEqual(['Home', 'About', 'Contact', 'Services']);
    const blog = apply(s, { type: 'collection.create', collectionId: 'posts', addToNavigation: true });
    expect(blog.results[0]).toMatchObject({ addedToNavigation: false, addedToFooter: true });
    expect(labels(blog.state, 'footer')).toEqual(['Home', 'About', 'Contact', 'Blog']);
  });

  it('writes no link into a footer list filled from somewhere else', () => {
    let s = run(createStarterState('business', 'Riverside Studio', false), { type: 'collection.create', collectionId: 'posts' });
    // Connected to the blog's posts, the list shows them: a link stored in it would never show.
    s = run(s, {
      type: 'instance.setListSource',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: footer(s).id,
      prop: 'links',
      source: { query: { collectionId: 'posts' }, fields: { label: 'title', link: 'entryLink' } }
    });
    expect(Object.keys(footer(s).listSources ?? {})).toEqual(['links']);
    const before = structuredClone(footer(s).props.links);
    const r = apply(s, { type: 'page.create', title: 'Services', addToNavigation: true });
    expect(r.results[0]).toMatchObject({ addedToNavigation: true, addedToFooter: false });
    expect(footer(r.state).props.links).toEqual(before);
  });

  it('starts a footer on its design’s links from them, and leaves the design as it is', () => {
    const s = createStarterState('business', 'Riverside Studio', false);
    delete footer(s).props.links;
    const def = s.components[footer(s).definitionId];
    (def.properties.links as { default: unknown }).default = [
      { id: 'd1', label: 'Shop', link: { type: 'url', target: 'https://shop.example.com' } }
    ];
    const defaults = structuredClone((def.properties.links as { default: unknown }).default) as Row[];
    const next = run(s, { type: 'page.create', title: 'Services', addToNavigation: true });
    expect(labels(next, 'footer')).toEqual(['Shop', 'Services']);
    expect(links(next, 'footer')[0]).toEqual(defaults[0]);
    expect((next.components[def.id].properties.links as { default: unknown }).default).toEqual(defaults);
  });
});

describe('the footer’s tagline and the site’s description', () => {
  const business = () => createStarterState('business', 'Riverside Studio', false);
  const tagline = (s: ProjectState) => footer(s).props.tagline;

  it('starts the Business footer’s tagline as the site’s description, and changes it with the description', () => {
    const s = business();
    expect(tagline(s)).toBe(s.site.description);
    expect(followsSiteDescription(s, footer(s), 'tagline')).toBe(true);
    const home = s.site.homePageId;
    const next = run(s, { type: 'site.update', name: 'Marlow & Daughters', description: 'Furniture repair and restoration in Marlow.' });
    expect(tagline(next)).toBe('Furniture repair and restoration in Marlow.');
    expect(footer(next).props.siteName).toBe('Marlow & Daughters');
    // The Home page has no search description of its own, so it shows the site's new default (#2160).
    expect(next.pages[home].seo.description).toBeUndefined();
    expect(pageSharing(next, next.pages[home]).description).toBe('Furniture repair and restoration in Marlow.');
    expect(followNote(next, footer(next), 'tagline')).toMatchObject({ follows: true });
    expect(siteDescriptionNote(next)).toBe('The footer’s tagline shows it too.');
  });

  it('keeps a tagline of the author’s own, and one the description comes to match, through later changes', () => {
    let s = business();
    s = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: footer(s).id,
      prop: 'tagline',
      value: 'Repairs since 1962.'
    });
    s = run(s, { type: 'site.update', description: 'Furniture repair in Marlow.' });
    expect(tagline(s)).toBe('Repairs since 1962.');
    expect(followNote(s, footer(s), 'tagline')).toMatchObject({ follows: false });
    expect(siteDescriptionNote(s)).toBeUndefined();
    // The description comes to say the tagline's words: the tagline is still the author's, and stays.
    s = run(s, { type: 'site.update', description: 'Repairs since 1962.' });
    expect(followsSiteDescription(s, footer(s), 'tagline')).toBe(false);
    s = run(s, { type: 'site.update', description: 'Repairs and restoration since 1962.' });
    expect(tagline(s)).toBe('Repairs since 1962.');
    // Edited to say the description again, it follows it again.
    s = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: footer(s).id,
      prop: 'tagline',
      value: 'Repairs and restoration since 1962.'
    });
    s = run(s, { type: 'site.update', description: 'Restoration since 1962.' });
    expect(tagline(s)).toBe('Restoration since 1962.');
  });

  it('keeps the tagline when the description is cleared, and a Blank site’s empty tagline stays empty', () => {
    const s = business();
    const cleared = run(s, { type: 'site.update', description: '' });
    expect(tagline(cleared)).toBe(tagline(s));
    const blank = createStarterState('blank', 'Harbour Bakery', false);
    const described = run(blank, { type: 'site.update', description: 'Bread baked overnight.' });
    expect(tagline(described)).toBe('');
    expect(followNote(described, footer(described), 'tagline')).toBeUndefined();
  });

  it('refuses a description the following tagline can’t hold, changing nothing, and takes one it can', () => {
    const s = business();
    const def = s.components[footer(s).definitionId];
    (def.properties.tagline as { maxLength?: number }).maxLength = 40;
    const long = 'Furniture repair, restoration and re-upholstery in Marlow.';
    expect(() => apply(s, { type: 'site.update', description: long })).toThrow(/footer’s tagline shows the site’s description/);
    expect(s.site.description).not.toBe(long);
    const next = run(s, { type: 'site.update', description: 'Furniture repair in Marlow.' });
    expect(tagline(next)).toBe('Furniture repair in Marlow.');
    // A tagline of its own is not held to the description.
    const own = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: footer(s).id,
      prop: 'tagline',
      value: 'Repairs since 1962.'
    });
    expect(run(own, { type: 'site.update', description: long }).site.description).toBe(long);
  });

  it('keeps the name’s and the tagline’s marks apart when one update changes both', () => {
    let s = business();
    // The header's own label and the footer's own tagline each come to match what the update sets.
    s = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId: s.site.shell.header.rootIds[0],
      prop: 'siteName',
      value: 'Marlow Works'
    });
    s = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: footer(s).id,
      prop: 'tagline',
      value: 'Repairs since 1962.'
    });
    s = run(s, { type: 'site.update', name: 'Marlow Works', description: 'Repairs since 1962.' });
    expect([...((footer(s).keepsText as string[] | undefined) ?? [])].sort()).toEqual(['tagline']);
    s = run(s, { type: 'site.update', name: 'Marlow Co', description: 'Restoration in Marlow.' });
    expect(tagline(s)).toBe('Repairs since 1962.');
    expect((s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode).props.siteName).toBe('Marlow Works');
    expect(footer(s).props.siteName).toBe('Marlow Co');
  });

  it('matches the description word for word, line breaks and spacing aside', () => {
    let s = business();
    s = run(s, { type: 'site.update', description: 'Calm rooms,\nmade well.' });
    expect(tagline(s)).toBe('Calm rooms,\nmade well.');
    s = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: footer(s).id,
      prop: 'tagline',
      value: 'Calm rooms, made  well.'
    });
    s = run(s, { type: 'site.update', description: 'Calm rooms, made to last.' });
    expect(tagline(s)).toBe('Calm rooms, made to last.');
  });
});

describe('what the AI’s preview check counts as reaching the shared parts', () => {
  it('counts a page added to the footer links alone, which every page shows (#4086)', () => {
    const s = createStarterState('business', 'Riverside Studio', false);
    const op: EditOperation = { type: 'page.create', title: 'Privacy Policy', addToFooter: true };
    expect(visibleReach([op], s)).toMatchObject({ shared: true, everywhere: true });
    expect(pagesTouched([op], s)).toBe('all');
    const header: EditOperation = { type: 'page.create', title: 'Services', addToNavigation: true, addToFooter: false };
    expect(visibleReach([header], s)).toMatchObject({ shared: true, everywhere: true });
    const neither: EditOperation = { type: 'page.create', title: 'Privacy Policy', addToFooter: false };
    expect(visibleReach([neither], s)).toMatchObject({ shared: false, everywhere: false });
  });

  it('counts a collection added to the menus, and a description the footer’s tagline shows', () => {
    const s = createStarterState('business', 'Riverside Studio', false);
    expect(visibleReach([{ type: 'collection.create', collectionId: 'posts', addToNavigation: true }], s).shared).toBe(true);
    expect(visibleReach([{ type: 'collection.create', collectionId: 'posts' }], s).shared).toBe(false);
    expect(visibleReach([{ type: 'site.update', description: 'Furniture repair in Marlow.' }], s).shared).toBe(true);
    // The same description, or one the footer doesn't show, is search only.
    expect(visibleReach([{ type: 'site.update', description: s.site.description }], s).shared).toBe(false);
    const own = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: footer(s).id,
      prop: 'tagline',
      value: 'Repairs since 1962.'
    });
    expect(visibleReach([{ type: 'site.update', description: 'Furniture repair in Marlow.' }], own).shared).toBe(false);
  });
});

describe('what the blog offers say about its menu links', () => {
  it('names the menus that took the link, and an offered one that didn’t', async () => {
    const { indexMenuLabel, indexMenuOffer, indexMenuSaid } = await import('../../src/renderer/src/lib/page-navigation');
    const both = { header: true, footer: true };
    expect(indexMenuOffer(createStarterState('business', 'Riverside Studio', false))).toEqual(both);
    expect(indexMenuLabel(both)).toBe('Add a Blog link to the header menu and footer links');
    expect(indexMenuLabel({ header: false, footer: true })).toBe('Add a Blog link to the footer links');
    // A collection of the author's own is named by its name (#4128), with the article that name takes.
    expect(indexMenuLabel(both, 'Events')).toBe('Add an Events link to the header menu and footer links');
    expect(indexMenuLabel({ header: true, footer: false }, 'Spaces')).toBe('Add a Spaces link to the header menu');
    expect(indexMenuLabel(both, '')).toBe('Add a link to the header menu and footer links');
    expect(indexMenuSaid({ addedToNavigation: false, addedToFooter: false }, both, 'Events')).toBe(
      'Its Events link could not join the header menu or the footer links. A menu can’t take a link when it is full or locked, shows links from somewhere else, or allows only labels shorter than this one.'
    );
    expect(indexMenuSaid({}, both)).toBe('');
    expect(indexMenuSaid({ addedToNavigation: true, addedToFooter: true }, both)).toBe(
      'Added the Blog link to the header menu and footer links.'
    );
    expect(indexMenuSaid({ addedToNavigation: true }, both)).toBe('Added the Blog link to the header menu.');
    expect(indexMenuSaid({ addedToNavigation: false, addedToFooter: true }, both)).toBe(
      'Added the Blog link to the footer links. It could not join the header menu, which is full or shows links from somewhere else.'
    );
    expect(indexMenuSaid({ addedToNavigation: true, addedToFooter: false }, both)).toBe(
      'Added the Blog link to the header menu. It could not join the footer links, which are full or show links from somewhere else.'
    );
    // A menu the site has none of is not said to have refused it.
    expect(indexMenuSaid({ addedToNavigation: false, addedToFooter: true }, { header: false, footer: true })).toBe(
      'Added the Blog link to the footer links.'
    );
    expect(indexMenuSaid({ addedToNavigation: false, addedToFooter: false }, both)).toBe(
      'Its Blog link could not join the header menu or the footer links, which are full or show links from somewhere else: link one to the Posts index in the header’s menu.'
    );
    expect(indexMenuSaid({ addedToNavigation: false }, { header: true, footer: false })).toBe(
      'Its Blog link could not join the header menu, which is full or shows links from somewhere else: link one to the Posts index in the header’s menu.'
    );
    // Offered the footer alone, a refusal points there, not at a header the site doesn't have.
    expect(indexMenuSaid({ addedToNavigation: false, addedToFooter: false }, { header: false, footer: true })).toBe(
      'Its Blog link could not join the footer links, which are full or show links from somewhere else: link one to the Posts index in the footer’s links.'
    );
  });
});
