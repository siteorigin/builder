/**
 * Links to a collection's index (#870): the blog's list of posts can be a link's destination wherever a page can, by
 * its collection's ID, so a link follows the blog when it moves; and starting the blog can add a header link to it,
 * within the menu's limit, as adding a page can.
 */
import { describe, expect, it } from 'vitest';
import type { LinkValue, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, captureClipboard } from '@pipeline/apply';
import { normalizeLink, normalizeRichText } from '@engine/values';
import { headerMenu, shellMenu } from '@engine/tree';
import { validateState } from '@pipeline/validate';
import { collectionLinkUses } from '@engine/page-links';
import { resolveLink } from '@generator/index';
import { visibleReach } from '@agent/preview-check';
import { collectionIndexRoutes, linkableIndexes } from '@shared/archives';
import { linkFromTarget, linkToTarget, richTextToMarkdown } from '@shared/richtext';
import { blocksFromDom } from '@shared/richtext-tree';
import { inlineLinkProblem } from '../../src/renderer/src/lib/link-problems';
import { articleLinks } from '../../src/renderer/src/lib/article-links';
import { describeLink, findContent } from '@shared/find-content';
import { serializeResult } from '@agent/result';
import { starterCollectionOps } from '@shared/content';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const site = () => createStarterState('business', 'Riverside Studio', false);
const blog = () => run(site(), { type: 'collection.create', collectionId: 'posts' });
const INDEX: LinkValue = { type: 'collection', target: 'posts' };
const menuId = (s: ProjectState) => headerMenu(s)!.node.id;
const menuLinks = (s: ProjectState) =>
  (headerMenu(s)!.node.props.links ?? headerMenu(s)!.schema.default) as Array<{ label: string; link: LinkValue }>;
/** Point the header's first menu link at a destination. */
const linkFirst = (s: ProjectState, link: unknown) => {
  const first = (menuLinks(s)[0] as unknown as { id: string }).id;
  return run(s, {
    type: 'instance.setProp',
    owner: { kind: 'shell', id: 'header' },
    nodeId: menuId(s),
    prop: 'links',
    itemId: first,
    field: 'link',
    value: link as LinkValue
  });
};

describe('links to a collection index', () => {
  it('stores the collection, by its ID, from an object, a token or the index address', () => {
    const s = blog();
    expect(normalizeLink({ type: 'collection', target: 'posts', anchor: 'top', rel: ['nofollow'] }, s, 'Link')).toEqual(INDEX);
    expect(normalizeLink({ type: 'collection', target: 'posts', newTab: true }, s, 'Link')).toEqual({ ...INDEX, newTab: true });
    expect(normalizeLink('collection:posts', s, 'Link')).toEqual(INDEX);
    expect(normalizeLink('/blog/', s, 'Link')).toEqual(INDEX);
    expect(normalizeLink('/blog', s, 'Link')).toEqual(INDEX);
    expect(() => normalizeLink({ type: 'collection', target: 'events' }, s, 'Link')).toThrow(/collection "events" does not exist/);
    // A page at an address wins over nothing: before the blog exists /blog/ is no destination.
    expect(() => normalizeLink('/blog/', site(), 'Link')).toThrow(/is not a page ID/);
    expect(
      validateOperation({ type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, nodeId: 'n', prop: 'links', value: INDEX }).ok
    ).toBe(true);
  });

  it('goes to the index at its current address, and shows its words alone without one', () => {
    let s = linkFirst(blog(), INDEX);
    expect(menuLinks(s)[0].link).toEqual(INDEX);
    expect(resolveLink(INDEX, { state: s })).toEqual({ href: '/blog/' });
    expect(resolveLink({ ...INDEX, newTab: true }, { state: s })).toEqual({ href: '/blog/', newTab: true });
    // Moved, the link follows it: the collection is the destination, not its address of the day.
    s = run(s, { type: 'collection.update', collectionId: 'posts', route: '/journal/' });
    expect(resolveLink(INDEX, { state: s })).toEqual({ href: '/journal/' });
    expect(collectionIndexRoutes(s)).toEqual({ posts: '/journal/' });
    // With its index turned off (as a hand edit can leave it) there is nowhere to go.
    const off = structuredClone(s);
    off.collections.posts.settings.pages = { detail: true, archive: false };
    expect(resolveLink(INDEX, { state: off })).toBeNull();
    expect(linkableIndexes(off)).toEqual([]);
    expect(resolveLink({ type: 'collection', target: 'events' }, { state: s })).toBeNull();
  });

  it('reads the index from rich text by its token or its address, and writes it back as the token', () => {
    const s = blog();
    const text = normalizeRichText('Read [the blog](/blog/) or [the posts](collection:posts).', s, 'Text');
    const spans = (text[0] as { spans: Array<{ link?: LinkValue }> }).spans.filter((x) => x.link);
    expect(spans.map((x) => x.link)).toEqual([INDEX, INDEX]);
    expect(richTextToMarkdown(text, s.pages)).toContain('[the blog](collection:posts)');
    expect(linkToTarget(INDEX, s.pages)).toBe('collection:posts');
    expect(() => normalizeRichText('[Events](collection:events)', s, 'Text')).toThrow(/collection "events" does not exist/);
  });

  it('keeps an index link edited on the canvas, where it shows as the address', () => {
    const s = blog();
    const indexes = collectionIndexRoutes(s);
    expect(linkFromTarget('/blog/', s.pages, false, undefined, indexes)).toEqual(INDEX);
    // A section of the index is no place to go: it has none.
    expect(linkFromTarget('/blog/#top', s.pages, false, undefined, indexes)).toBeNull();
    const dom = [{ tag: 'p', children: [{ tag: 'a', href: '/blog/', children: ['All posts'] }] }];
    const read = blocksFromDom(dom, s.pages, undefined, indexes);
    expect(read.droppedLinks).toBe(0);
    expect(read.blocks).toEqual([{ type: 'p', spans: [{ text: 'All posts', link: INDEX }] }]);
    // Without the indexes the address is no page, and the link would be dropped: the canvas passes them.
    expect(blocksFromDom(dom, s.pages).droppedLinks).toBe(1);
    expect(inlineLinkProblem('/blog/', s.pages, indexes)).toBeNull();
    expect(inlineLinkProblem('/blog/', s.pages)).toMatch(/No page has the address \/blog\//);
    expect(inlineLinkProblem('collection:events', s.pages, indexes)).toMatch(/no index on the website/);
  });

  it('keeps an index link in a post the writer reads back', () => {
    const s = run(blog(), {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_one1',
      title: 'One',
      body: ['See [all posts](collection:posts).']
    });
    const body = s.collections.posts.entries.en_one1.body;
    expect(body).toEqual([{ type: 'p', spans: [{ text: 'See ' }, { text: 'all posts', link: INDEX }, { text: '.' }] }]);
    expect(articleLinks(s).link('collection:posts', false, [])).toEqual(INDEX);
    expect(articleLinks(s).link(`so-link:${JSON.stringify(INDEX)}`, true, [])).toEqual(INDEX);
    expect(articleLinks(s).link('collection:events', false, [])).toBeNull();
    expect(describeLink(s, INDEX)).toBe('Posts index (/blog/)');
    // A term's archive is named by the term, at its address while the website has it (#3140).
    const filed = run(
      s,
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Tools' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_tools', title: 'Tools', publishedAt: '2026-01-02', draft: false },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_tools', terms: { tags: ['tools'] } }
    );
    expect(describeLink(filed, { ...INDEX, term: { taxonomy: 'tags', id: 'tools' } })).toBe('Tools archive of Posts (/blog/tag/tools/)');
  });

  it('refuses to remove a collection while a link outside it goes to its index', () => {
    const s = linkFirst(blog(), INDEX);
    expect(collectionLinkUses(s, 'posts')).toHaveLength(1);
    expect(() => applyOperations(s, [{ type: 'collection.remove', collectionId: 'posts' }])).toThrow(
      /1 link outside the Posts collection points to its list or its entries: “Home” in Header\./
    );
    // Its own posts' links to it go with it.
    const own = run(blog(), {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_one1',
      title: 'One',
      body: ['See [all posts](collection:posts).']
    });
    expect(run(own, { type: 'collection.remove', collectionId: 'posts' }).collections).not.toHaveProperty('posts');
  });

  it('refuses a link to a collection with no index, and turning an index off while a page links to it', () => {
    const team = run(blog(), { type: 'collection.create', collectionId: 'team', name: 'Team', pages: { detail: false, archive: false } });
    expect(() => normalizeLink({ type: 'collection', target: 'team' }, team, 'Link')).toThrow(
      /Team collection has no index on the website/
    );
    const linked = linkFirst(blog(), INDEX);
    expect(() =>
      applyOperations(linked, [{ type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } }])
    ).toThrow(/1 link goes to the Posts index: “Home” in Header\./);
    // A post's text holding one holds it on too: the post could not be saved with a link to no index.
    const own = run(blog(), {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_one1',
      title: 'One',
      body: ['See [all posts](collection:posts).']
    });
    expect(() =>
      applyOperations(own, [{ type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } }])
    ).toThrow(/1 link goes to the Posts index: “all posts” in One \(Posts\)\./);
    // Moving it keeps its index, so nothing holds that back.
    expect(run(linked, { type: 'collection.update', collectionId: 'posts', route: '/journal/' }).collections.posts.settings.route).toBe(
      '/journal/'
    );
  });

  it('names every link holding an index on, by its text and where it is, at the first attempt', () => {
    const linked = linkFirst(blog(), INDEX);
    const label = menuLinks(linked)[0].label;
    const post = (id: string, title: string, body: string[]): EditOperation => ({
      type: 'entry.create',
      collectionId: 'posts',
      entryId: id,
      title,
      body
    });
    const s = run(
      linked,
      post('en_one1', 'One', ['See [all posts](collection:posts).']),
      post('en_two2', 'Two', ['See [all posts](collection:posts).']),
      post('en_three', 'Three', ['Read [the blog](collection:posts) and [the blog](collection:posts) again.']),
      post('en_four4', 'Four', ['Back to [every post](collection:posts).'])
    );
    const all = `“${label}” in Header, “all posts” in One (Posts), “all posts” in Two (Posts), “the blog” in Three (Posts) (2 links), “every post” in Four (Posts)`;
    expect(() =>
      applyOperations(s, [{ type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } }])
    ).toThrow(`6 links go to the Posts index: ${all}. Point them elsewhere before turning the index off.`);
    // Two posts of one title are two places, told apart by their slugs.
    const twins = run(s, post('en_again', 'One', ['See [all posts](collection:posts).']));
    expect(() =>
      applyOperations(twins, [{ type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } }])
    ).toThrow(/“all posts” in One \(Posts\) with the slug one, .*“all posts” in One \(Posts\) with the slug one-2[,.]/);
    // The collection's own layout holds it too, and is named with the rest.
    const inLayout = structuredClone(s);
    const layout = inLayout.collections.posts.settings.template!;
    layout.nodes.n_back1 = { id: 'n_back1', kind: 'link', name: 'Back', label: 'All work', link: INDEX } as never;
    expect(() =>
      applyOperations(inLayout, [{ type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } }])
    ).toThrow(/7 links go to the Posts index: .*“All work” in Posts layout/);
    // Removing the collection takes its own posts' links with it, and names the rest the same way.
    expect(() => applyOperations(s, [{ type: 'collection.remove', collectionId: 'posts' }])).toThrow(
      `1 link outside the Posts collection points to its list or its entries: “${label}” in Header. Point it elsewhere first.`
    );
  });

  it('tells the assistant how to reach every link when a refusal is too long for one result', () => {
    const posts = Array.from({ length: 500 }, (_, i): EditOperation => ({
      type: 'entry.create',
      collectionId: 'posts',
      entryId: `en_many${i}`,
      title: `A rather long title for post number ${i}`,
      body: ['See [all posts](collection:posts).']
    }));
    const s = run(blog(), ...posts);
    let refused: { message: string; details?: unknown } | undefined;
    try {
      applyOperations(s, [{ type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } }]);
    } catch (e) {
      refused = e as { message: string; details?: unknown };
    }
    const said = JSON.parse(
      serializeResult({
        ok: false,
        revision: 1,
        error: { code: 'INVALID_ARGUMENT', recoverable: true, message: refused!.message, details: refused!.details }
      })
    );
    expect(said.leftOut).toContain('error.message');
    expect(said.note).toContain('search_site_content for "/blog/"');
    // The search it names finds every one of them.
    expect(findContent(s, '/blog/').filter((m) => m.kind === 'link')).toHaveLength(500);
  });

  it('refuses pasting a copied link to a collection that has gone since', () => {
    const s = blog();
    const home = s.pages[s.site.homePageId];
    const hero = Object.values(home.nodes).find((n) => n.kind === 'instance' && s.components[n.definitionId]?.properties.primaryLink)!;
    const op: EditOperation = {
      type: 'instance.setProp',
      owner: { kind: 'page', id: home.id },
      nodeId: hero.id,
      prop: 'primaryLink',
      value: INDEX
    };
    const linked = run(s, op);
    expect((linked.pages[home.id].nodes[hero.id] as { props: Record<string, unknown> }).props.primaryLink).toEqual(INDEX);
    const clip = captureClipboard(linked, home.id, hero.id);
    expect(clip.collections).toEqual({ posts: 'Posts' });
    const unlinked = run(linked, { ...op, value: { type: 'none', target: '' } } as EditOperation);
    const paste: EditOperation = { type: 'node.paste', clipboardId: clip.id, toOwner: { kind: 'page', id: home.id } };
    expect(applyOperations(unlinked, [paste], { clipboards: [clip] }).state).toBeTruthy();
    const removed = run(unlinked, { type: 'collection.remove', collectionId: 'posts' });
    expect(() => applyOperations(removed, [paste], { clipboards: [clip] })).toThrow(/links to the Posts index, which has been removed/);
    // Its index turned off since is no place to paste a link to either.
    const off = run(unlinked, { type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } });
    expect(() => applyOperations(off, [paste], { clipboards: [clip] })).toThrow(/links to the Posts index/);
  });

  it('reports a link to a collection that is gone, as a hand edit leaves it', () => {
    const s = linkFirst(blog(), INDEX);
    const broken = structuredClone(s);
    delete broken.collections.posts;
    expect(validateState(s).filter((d) => d.code === 'LINK_BROKEN')).toEqual([]);
    expect(
      validateState(broken)
        .filter((d) => d.code === 'LINK_BROKEN')
        .map((d) => d.message)
    ).toEqual([expect.stringMatching(/a collection that no longer exists/)]);
  });

  it('adds a Blog link to the header menu when the blog is started with one', () => {
    const start = site();
    const before = menuLinks(start).length;
    const r = applyOperations(start, [{ type: 'collection.create', collectionId: 'posts', addToNavigation: true }]);
    expect(r.results[0]).toMatchObject({ collectionId: 'posts', addedToNavigation: true });
    const links = menuLinks(r.state);
    expect(links).toHaveLength(before + 1);
    // Every link the menu had stays as it was, and the blog's comes after them, at the top level.
    expect(links.slice(0, before)).toEqual(menuLinks(start));
    expect(links[links.length - 1]).toMatchObject({ label: 'Blog', link: INDEX });
    expect((links[links.length - 1] as { sub?: boolean }).sub).not.toBe(true);
    expect(resolveLink(links[links.length - 1].link, { state: r.state })).toEqual({ href: '/blog/' });
    // Without the ask nothing joins the menu, and the result says nothing about it.
    const plain = applyOperations(site(), [{ type: 'collection.create', collectionId: 'posts' }]);
    expect(plain.results[0]).not.toHaveProperty('addedToNavigation');
    expect(menuLinks(plain.state)).toHaveLength(before);
  });

  it('names the link after a renamed blog instead of "Blog" (#1311)', () => {
    const start = site();
    const r = applyOperations(start, [
      { type: 'collection.create', collectionId: 'posts', name: 'Journal', route: '/journal/', addToNavigation: true }
    ]);
    expect(r.results[0]).toMatchObject({ addedToNavigation: true });
    const last = menuLinks(r.state).at(-1)!;
    expect(last).toMatchObject({ label: 'Journal', link: INDEX });
    expect(resolveLink(last.link, { state: r.state })).toEqual({ href: '/journal/' });
    // A blog left with no name of its own (only spaces) still shows "Blog" rather than a blank link.
    const blank = applyOperations(start, [{ type: 'collection.create', collectionId: 'posts', name: '   ', addToNavigation: true }]);
    expect(menuLinks(blank.state).at(-1)).toMatchObject({ label: 'Blog', link: INDEX });
    // Only the blog becomes "Blog": another collection called Posts keeps its name.
    const other = applyOperations(start, [
      { type: 'collection.create', collectionId: 'case-studies', name: 'Posts', addToNavigation: true }
    ]);
    expect(menuLinks(other.state).at(-1)).toMatchObject({ label: 'Posts', link: { type: 'collection', target: 'case-studies' } });
  });

  it('renames the menu link it added when the collection is renamed, and leaves one the author named (#1792)', () => {
    const s = run(site(), { type: 'collection.create', collectionId: 'posts', addToNavigation: true });
    expect(menuLinks(s).at(-1)).toMatchObject({ label: 'Blog', link: INDEX });
    const renamed = run(s, { type: 'collection.update', collectionId: 'posts', name: 'Voyage Dispatches' });
    expect(menuLinks(renamed).at(-1)).toMatchObject({ label: 'Voyage Dispatches', link: INDEX });
    // Renamed again, it follows from the name it had.
    const again = run(renamed, { type: 'collection.update', collectionId: 'posts', name: 'Logbook' });
    expect(menuLinks(again).at(-1)).toMatchObject({ label: 'Logbook', link: INDEX });
    // Back to the ready-made name, the blog's link is "Blog" again.
    expect(menuLinks(run(again, { type: 'collection.update', collectionId: 'posts', name: 'Posts' })).at(-1)).toMatchObject({
      label: 'Blog',
      link: INDEX
    });
    // Every other link stays as it was.
    expect(menuLinks(renamed).slice(0, -1)).toEqual(menuLinks(s).slice(0, -1));
    // A link the author named themselves keeps its words.
    const own = (menuLinks(s).at(-1) as unknown as { id: string }).id;
    const named = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId: menuId(s),
      prop: 'links',
      itemId: own,
      field: 'label',
      value: 'Stories'
    });
    expect(menuLinks(run(named, { type: 'collection.update', collectionId: 'posts', name: 'Voyage Dispatches' })).at(-1)).toMatchObject({
      label: 'Stories',
      link: INDEX
    });
    // Another collection's link follows its own name.
    const cases = run(site(), { type: 'collection.create', collectionId: 'case-studies', name: 'Case studies', addToNavigation: true });
    expect(menuLinks(run(cases, { type: 'collection.update', collectionId: 'case-studies', name: 'Projects' })).at(-1)).toMatchObject({
      label: 'Projects',
      link: { type: 'collection', target: 'case-studies' }
    });
    // A link with the same words to somewhere else keeps them.
    const both = run(cases, {
      type: 'collection.create',
      collectionId: 'posts',
      name: 'Case studies',
      route: '/journal/',
      addToNavigation: true
    });
    expect(menuLinks(run(both, { type: 'collection.update', collectionId: 'posts', name: 'Journal' })).slice(-2)).toMatchObject([
      { label: 'Case studies', link: { type: 'collection', target: 'case-studies' } },
      { label: 'Journal', link: INDEX }
    ]);
    // A link to one of its terms' archives that reads as the name is the term's, not the index's: it keeps its words (#3140).
    const soil = run(s, { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Soil' });
    const archived = run(soil, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId: menuId(s),
      prop: 'links',
      itemId: own,
      field: 'link',
      value: 'collection:posts/categories/soil'
    });
    expect(menuLinks(run(archived, { type: 'collection.update', collectionId: 'posts', name: 'Voyage Dispatches' })).at(-1)).toMatchObject({
      label: 'Blog',
      link: { ...INDEX, term: { taxonomy: 'categories', id: 'soil' } }
    });
    // A name with a line break, which the menu shows as a space, still follows the next rename.
    const broken = run(s, { type: 'collection.update', collectionId: 'posts', name: 'Field\nNotes' });
    expect(menuLinks(run(broken, { type: 'collection.update', collectionId: 'posts', name: 'Logbook' })).at(-1)).toMatchObject({
      label: 'Logbook',
      link: INDEX
    });
  });

  it('renames the footer’s copy of the link too, and keeps a link whose menu can’t hold the new name (#1792)', () => {
    let s = run(site(), { type: 'collection.create', collectionId: 'posts', addToNavigation: true });
    const footer = shellMenu(s, 'footer')!;
    s = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: footer.node.id,
      prop: 'links',
      value: [{ label: 'Blog', link: INDEX }]
    });
    const footerLinks = (x: ProjectState) => shellMenu(x, 'footer')!.node.props.links as Array<{ label: string; link: LinkValue }>;
    const renamed = run(s, { type: 'collection.update', collectionId: 'posts', name: 'Voyage Dispatches' });
    expect(footerLinks(renamed)).toMatchObject([{ label: 'Voyage Dispatches', link: INDEX }]);
    // A header whose labels hold at most 8 characters keeps "Blog", and the rename still lands.
    const short = structuredClone(s);
    (headerMenu(short)!.schema.fields.label as { maxLength?: number }).maxLength = 8;
    const r = applyOperations(short, [{ type: 'collection.update', collectionId: 'posts', name: 'Voyage Dispatches' }]);
    expect(r.state.collections.posts.settings.name).toBe('Voyage Dispatches');
    expect(menuLinks(r.state).at(-1)).toMatchObject({ label: 'Blog', link: INDEX });
  });

  it('counts a rename as reaching the shared parts while their menus link to its index (#1792)', () => {
    const rename: EditOperation = { type: 'collection.update', collectionId: 'posts', name: 'Voyage Dispatches' };
    expect(visibleReach([rename], run(site(), { type: 'collection.create', collectionId: 'posts', addToNavigation: true })).shared).toBe(
      true
    );
    expect(visibleReach([rename], blog()).shared).toBe(false);
    // A footer-only link counts too.
    const plain = blog();
    const footerId = shellMenu(plain, 'footer')!.node.id;
    const setFooter = (x: ProjectState, label: string) =>
      run(x, {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'footer' },
        nodeId: footerId,
        prop: 'links',
        value: [{ label, link: INDEX }]
      });
    const onlyFooter = setFooter(plain, 'Blog');
    expect(visibleReach([rename], onlyFooter).shared).toBe(true);
    // With the state it led to, only a rename that relabelled a link counts.
    expect(visibleReach([rename], onlyFooter, applyOperations(onlyFooter, [rename]).state).shared).toBe(true);
    const worded = setFooter(plain, 'Stories');
    expect(visibleReach([rename], worded).shared).toBe(true);
    expect(visibleReach([rename], worded, applyOperations(worded, [rename]).state).shared).toBe(false);
  });

  it('leaves a menu with a full top level as it is, and still starts the blog', () => {
    const start = site();
    let s = start;
    const menu = headerMenu(s)!;
    // The blog's link goes at the top level, so a full top level has no room for it, whatever room its submenus have.
    const max = menu.schema.maxTopLevel!;
    expect(max).toBeGreaterThan(0);
    expect(menu.schema.max).toBeGreaterThan(max);
    const full = Array.from({ length: max }, (_, i) => ({ label: `Link ${i + 1}`, link: { type: 'page', target: s.site.homePageId } }));
    s = run(s, { type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, nodeId: menu.node.id, prop: 'links', value: full });
    const r = applyOperations(s, [{ type: 'collection.create', collectionId: 'posts', addToNavigation: true }]);
    expect(r.results[0]).toMatchObject({ collectionId: 'posts', addedToNavigation: false });
    expect(menuLinks(r.state)).toEqual(menuLinks(s));
    expect(r.state.collections).toHaveProperty('posts');
    // With room for exactly one more, the blog takes it.
    const room = run(start, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId: menu.node.id,
      prop: 'links',
      value: full.slice(1)
    });
    const fits = applyOperations(room, [{ type: 'collection.create', collectionId: 'posts', addToNavigation: true }]);
    expect(fits.results[0]).toMatchObject({ addedToNavigation: true });
    expect(menuLinks(fits.state)).toHaveLength(max);
  });

  it('starts the blog without the link when the menu’s rows can’t hold it', () => {
    const s = structuredClone(site());
    // A header whose link labels are too short for "Blog" (#1509): the blog, or an import that makes it, still lands.
    const label = headerMenu(s)!.schema.fields.label as { maxLength?: number };
    expect(s.components[headerMenu(s)!.node.definitionId].properties.links).toBe(headerMenu(s)!.schema);
    label.maxLength = 3;
    // The menu's own rows fit the limit, with room to spare: only the new link is refused.
    for (const link of menuLinks(s)) link.label = link.label.slice(0, 3);
    expect(menuLinks(s).length).toBeLessThan(headerMenu(s)!.schema.max!);
    const before = menuLinks(s);
    const r = applyOperations(s, [{ type: 'collection.create', collectionId: 'posts', addToNavigation: true }]);
    expect(r.results[0]).toMatchObject({ addedToNavigation: false });
    expect(menuLinks(r.state)).toEqual(before);
    expect(r.state.collections).toHaveProperty('posts');
  });

  it('lists the indexes a link can go to, and starts the blog without a menu link unless asked', () => {
    const s = blog();
    const ops = starterCollectionOps(site(), 'posts')!.ops;
    expect(ops).toEqual([{ type: 'collection.create', collectionId: 'posts' }]);
    expect(linkableIndexes(s)).toEqual([{ id: 'posts', name: 'Posts', route: '/blog/' }]);
  });
});
