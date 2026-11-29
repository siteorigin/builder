/**
 * The shared footer keeps up with the site (#1882): a page or collection added to the site's menus joins the footer's
 * links as well as the header's, and the footer's tagline follows the site's description while it says it.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, LinkValue, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { shellMenu } from '@engine/tree';
import { followNote, followsSiteDescription, siteDescriptionNote } from '@shared/site-name';
import { visibleReach } from '@agent/preview-check';

const apply = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops);
const run = (s: ProjectState, ...ops: EditOperation[]) => apply(s, ...ops).state;
type Row = { id: string; label: string; link: LinkValue; sub?: boolean };
const links = (s: ProjectState, part: 'header' | 'footer') => {
  const menu = shellMenu(s, part)!;
  return (menu.node.props.links ?? menu.schema.default) as Row[];
};
const labels = (s: ProjectState, part: 'header' | 'footer') => links(s, part).map((l) => l.label);
const footer = (s: ProjectState) => s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
const setFooterLinks = (s: ProjectState, value: unknown) => run(s, { type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' }, nodeId: footer(s).id, prop: 'links', value: value as LinkValue[] });

describe('pages and collections added to the site menus', () => {
  it('fills a Blank site’s footer links as its header menu fills, the blog’s link included', () => {
    let s = createStarterState('blank', 'Harbour Bakery', false);
    expect(labels(s, 'footer')).toEqual(['Home']);
    const about = apply(s, { type: 'page.create', title: 'About', addToNavigation: true });
    expect(about.results[0]).toMatchObject({ addedToNavigation: true, addedToFooter: true });
    s = run(about.state, { type: 'page.create', title: 'Contact', addToNavigation: true });
    const made = apply(s, { type: 'collection.create', collectionId: 'posts', addToNavigation: true });
    expect(made.results[0]).toMatchObject({ addedToNavigation: true, addedToFooter: true });
    s = made.state;
    expect(labels(s, 'header')).toEqual(['Home', 'About', 'Contact', 'Blog']);
    expect(labels(s, 'footer')).toEqual(['Home', 'About', 'Contact', 'Blog']);
    const row = links(s, 'footer')[1];
    expect(row.link).toEqual({ type: 'page', target: about.results[0].pageId });
    expect(row.sub).not.toBe(true);
    expect(links(s, 'footer')[3].link).toEqual({ type: 'collection', target: 'posts' });
    // Each row is the footer's own, with an ID of its own.
    expect(new Set(links(s, 'footer').map((l) => l.id)).size).toBe(4);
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
    expect(links(s, 'header').findIndex((l) => l.label === 'Team')).toBe(links(s, 'header').findIndex((l) => (l.link as { target?: string }).target === about) + 1);
  });

  it('adds the link to the footer when the header menu is full, and to neither menu the other can’t take', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    const header = shellMenu(s, 'header')!;
    const max = header.schema.max!;
    expect(max).toBeGreaterThan(0);
    const home = links(s, 'header')[0];
    const full = Array.from({ length: max }, (_, i) => ({ label: `Link ${i + 1}`, link: home.link }));
    s = run(s, { type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, nodeId: header.node.id, prop: 'links', value: full as LinkValue[] });
    const page = apply(s, { type: 'page.create', title: 'Services', addToNavigation: true });
    expect(page.results[0]).toMatchObject({ addedToNavigation: false, addedToFooter: true });
    expect(labels(page.state, 'header')).toHaveLength(max);
    expect(labels(page.state, 'footer')).toEqual(['Home', 'About', 'Contact', 'Services']);
    const blog = apply(s, { type: 'collection.create', collectionId: 'posts', addToNavigation: true });
    expect(blog.results[0]).toMatchObject({ addedToNavigation: false, addedToFooter: true });
    expect(labels(blog.state, 'footer')).toEqual(['Home', 'About', 'Contact', 'Blog']);
  });

  it('writes no link into a footer list filled from somewhere else', () => {
    const s = run(createStarterState('business', 'Riverside Studio', false), { type: 'collection.create', collectionId: 'posts' });
    // Set up as the engine keeps a list connected to a collection; the link would never show there.
    footer(s).listSources = { links: { query: { collection: 'posts' }, fields: { label: 'title' } } as unknown as NonNullable<InstanceNode['listSources']>[string] };
    const before = structuredClone(footer(s).props.links);
    const r = apply(s, { type: 'page.create', title: 'Services', addToNavigation: true });
    expect(r.results[0]).toMatchObject({ addedToNavigation: true, addedToFooter: false });
    expect(footer(r.state).props.links).toEqual(before);
  });

  it('starts a footer on its design’s links from them, and leaves the design as it is', () => {
    const s = createStarterState('business', 'Riverside Studio', false);
    delete footer(s).props.links;
    const def = s.components[footer(s).definitionId];
    const defaults = structuredClone((def.properties.links as { default: unknown }).default) as Row[];
    const next = run(s, { type: 'page.create', title: 'Services', addToNavigation: true });
    expect(labels(next, 'footer')).toEqual([...defaults.map((l) => l.label), 'Services']);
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
    // The Home page's own search description is its own: the site's default is what changed.
    expect(next.pages[home].seo.description).toBe(s.pages[home].seo.description);
    expect(followNote(next, footer(next), 'tagline')).toMatchObject({ follows: true });
    expect(siteDescriptionNote(next)).toBe('The footer’s tagline shows it too.');
  });

  it('keeps a tagline of the author’s own, and one the description comes to match, through later changes', () => {
    let s = business();
    s = run(s, { type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' }, nodeId: footer(s).id, prop: 'tagline', value: 'Repairs since 1962.' });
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
    s = run(s, { type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' }, nodeId: footer(s).id, prop: 'tagline', value: 'Repairs and restoration since 1962.' });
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

  it('matches the description word for word, line breaks and spacing aside', () => {
    let s = business();
    s = run(s, { type: 'site.update', description: 'Calm rooms,\nmade well.' });
    expect(tagline(s)).toBe('Calm rooms,\nmade well.');
    s = run(s, { type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' }, nodeId: footer(s).id, prop: 'tagline', value: 'Calm rooms, made  well.' });
    s = run(s, { type: 'site.update', description: 'Calm rooms, made to last.' });
    expect(tagline(s)).toBe('Calm rooms, made to last.');
  });
});

describe('what the AI’s preview check counts as reaching the shared parts', () => {
  it('counts a collection added to the menus, and a description the footer’s tagline shows', () => {
    const s = createStarterState('business', 'Riverside Studio', false);
    expect(visibleReach([{ type: 'collection.create', collectionId: 'posts', addToNavigation: true }], s).shared).toBe(true);
    expect(visibleReach([{ type: 'collection.create', collectionId: 'posts' }], s).shared).toBe(false);
    expect(visibleReach([{ type: 'site.update', description: 'Furniture repair in Marlow.' }], s).shared).toBe(true);
    // The same description, or one the footer doesn't show, is search only.
    expect(visibleReach([{ type: 'site.update', description: s.site.description }], s).shared).toBe(false);
    const own = run(s, { type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' }, nodeId: footer(s).id, prop: 'tagline', value: 'Repairs since 1962.' });
    expect(visibleReach([{ type: 'site.update', description: 'Furniture repair in Marlow.' }], own).shared).toBe(false);
  });
});
