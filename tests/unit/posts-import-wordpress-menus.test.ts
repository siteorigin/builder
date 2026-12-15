/**
 * A WordPress site's navigation menus (#3706): read from an export or a database dump into the import's menus, each
 * link pointed at the post, page or category the import makes of what it went to, and checked against the project as
 * the import leaves it, so the review knows which links come, which are left out and why, and what the header and
 * footer would take of each. Locations a database names suggest the part of the site a menu fills.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { headerMenu, shellMenu } from '@engine/tree';
import type { ProjectState } from '@shared/types';
import { readWxr } from '../../src/main/posts-import/wxr';
import { keptItem, keptSiteHeader, wordpressSource } from '../../src/main/posts-import/wordpress-source';
import { folderLookup } from '../../src/main/posts-import/pictures';
import { checkPlan, planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { clipLabel, menuOperations, suggestedParts } from '../../src/main/posts-import/menus';
import type { ParsedSource } from '../../src/main/posts-import/source';
import type { WordPressSite } from '../../src/main/posts-import/wordpress-site';
import { MENU_ITEMS, menuExport } from './fixtures/posts-import/wordpress-menus';
import { blockMenuExport, navigation, postsPageExport } from './fixtures/posts-import/wordpress-posts-page';

const fresh = () => createStarterState('business', 'Riverside Bakery', false);
const pagesOf = (state: ProjectState) => Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));

async function source(
  state: ProjectState,
  site: WordPressSite = readWxr(menuExport(), 'export.xml'),
  chosenPostsPage?: string
): Promise<ParsedSource> {
  return wordpressSource(site, {
    label: 'export.xml',
    pictures: folderLookup('/nowhere', '/nowhere'),
    pages: pagesOf(state),
    withPages: true,
    readFrom: 'export',
    ...(chosenPostsPage ? { chosenPostsPage } : {})
  });
}

describe('WordPress menus read from an export (#3706)', () => {
  it('reads both menus in their order, nested as the site nests them, each link to what it went to', async () => {
    const src = await source(fresh());
    expect(src.menus?.map((m) => [m.id, m.name, m.locations])).toEqual([
      ['30', 'Main', []],
      ['31', 'Footer', []]
    ]);
    const [main, footer] = src.menus!;
    expect(main.items.map((it) => [it.id, it.parent ?? null, it.label, it.target.kind])).toEqual([
      ['101', null, 'Home', 'home'],
      // No words of its own: its page's title.
      ['102', null, 'About us', 'page'],
      ['103', null, 'Services', 'none'],
      ['104', '103', 'Winter workshop & tasting', 'post'],
      ['105', '104', 'News', 'term'],
      ['106', '103', 'Old post', 'post'],
      ['107', null, 'Shop', 'url'],
      ['108', null, 'Summer plans', 'post']
    ]);
    expect(main.items.find((it) => it.id === '106')!.target).toEqual({
      kind: 'post',
      postId: '3',
      why: 'what it links to is in the trash or was never published'
    });
    expect(main.items.find((it) => it.id === '107')).toMatchObject({ newTab: true, target: { kind: 'url', url: 'https://shop.example/' } });
    expect(footer.items.map((it) => it.label)).toEqual(['Contact', 'Spring menu']);
    // Its items come as its links, not among what is left out.
    expect(src.skipped.join(' ')).not.toContain('menu item');
  });

  it('reads the same menus from what a review keeps of the site', async () => {
    const site = readWxr(menuExport(), 'export.xml');
    const kept: WordPressSite = { ...keptSiteHeader(site), items: site.items.map((i) => keptItem(i)) };
    expect((await source(fresh(), kept)).menus).toEqual((await source(fresh())).menus);
  });

  it('names a link to a media file or another grouping’s archive the same from what a review keeps', async () => {
    // A link with no words of its own takes its target's: a picture's title, a product category's name.
    const xml = menuExport([
      ...MENU_ITEMS,
      { id: 109, menu: 'main', order: 9, type: 'post_type', object: 'attachment', objectId: 77 },
      { id: 110, menu: 'main', order: 10, type: 'taxonomy', object: 'product_cat', objectId: 40 }
    ])
      .replace(
        '</channel>',
        '<wp:term><wp:term_id>40</wp:term_id><wp:term_taxonomy><![CDATA[product_cat]]></wp:term_taxonomy><wp:term_slug><![CDATA[breads]]></wp:term_slug><wp:term_name><![CDATA[Breads]]></wp:term_name></wp:term><wp:term><wp:term_id>41</wp:term_id><wp:term_taxonomy><![CDATA[product_cat]]></wp:term_taxonomy><wp:term_slug><![CDATA[cakes]]></wp:term_slug><wp:term_name><![CDATA[Cakes]]></wp:term_name></wp:term></channel>'
      )
      .replace(
        '</channel>',
        '<item><title><![CDATA[Opening hours card]]></title><wp:post_id>77</wp:post_id><wp:status><![CDATA[inherit]]></wp:status><wp:post_type><![CDATA[attachment]]></wp:post_type><wp:attachment_url><![CDATA[https://riverside.example/wp-content/uploads/hours.png]]></wp:attachment_url></item></channel>'
      );
    const site = readWxr(xml, 'export.xml');
    const kept: WordPressSite = { ...keptSiteHeader(site), items: site.items.map((i) => keptItem(i)) };
    const read = (await source(fresh())).menus;
    const left = (await source(fresh(), site)).menus![0].items.slice(-2).map((it) => it.label);
    expect(left).toEqual(['Opening hours card', 'Breads']);
    expect((await source(fresh(), kept)).menus).toEqual((await source(fresh(), site)).menus);
    expect(read).not.toEqual((await source(fresh(), site)).menus);
    // Only the grouping a menu links to is kept of the others.
    expect(kept.terms.filter((t) => t.taxonomy === 'product_cat').map((t) => t.slug)).toEqual(['breads']);
  });

  it('reads and plans each item once when two share an ID in a loop of parents', async () => {
    // A damaged export: 301 under 302, 302 under 301 (both to posts the export lacks), and a second 301 at the top.
    const xml = menuExport([
      { id: 301, menu: 'footer', order: 1, parent: 302, title: 'One', type: 'post_type', object: 'post', objectId: 900 },
      { id: 302, menu: 'footer', order: 2, parent: 301, title: 'Two', type: 'post_type', object: 'post', objectId: 901 },
      { id: 301, menu: 'footer', order: 3, title: 'One again', type: 'custom', object: 'custom', url: '#' }
    ]);
    const state = fresh();
    const src = await source(state, readWxr(xml, 'export.xml'));
    expect(src.menus![0].items.map((it) => [it.label, it.parent ?? null])).toEqual([
      ['One', null],
      ['Two', '301']
    ]);
    expect(src.skipped).toContain('1 menu item: it is in no menu the import can bring.');
    const [footer] = checkPlan(state, planPostImport(state, src, '2026-12-06', { check: false }));
    expect(footer.preview.items.map((it) => [it.label, it.depth, !!it.left])).toEqual([
      ['One', 0, true],
      ['Two', 1, true]
    ]);
  });

  it('names the post type of links whose targets the export has none of, telling each apart (#6203)', async () => {
    // An export of All content that left out a type not set to be exported: its menu items still name the type and IDs.
    const xml = menuExport([
      ...MENU_ITEMS,
      { id: 401, menu: 'main', order: 11, type: 'post_type', object: 'letting_team', objectId: 61 },
      { id: 402, menu: 'main', order: 12, type: 'post_type', object: 'letting_team', objectId: 62 },
      { id: 403, menu: 'main', order: 13, type: 'post_type', object: 'post', objectId: 905 },
      { id: 404, menu: 'main', order: 14, type: 'post_type', object: 'attachment', objectId: 906 }
    ]);
    const state = fresh();
    const src = await source(state, readWxr(xml, 'export.xml'));
    expect(src.menus![0].items.slice(-4).map((it) => [it.label, it.target])).toEqual([
      [
        'Untitled',
        { kind: 'lost', why: 'it links to “letting_team” item 61, and the export has no “letting_team” items', absentType: 'letting_team' }
      ],
      [
        'Untitled',
        { kind: 'lost', why: 'it links to “letting_team” item 62, and the export has no “letting_team” items', absentType: 'letting_team' }
      ],
      // A post the export lacks, of a type it has: an item missing, not its type.
      ['Untitled', { kind: 'lost', why: 'it links to “post” item 905, which is not in the export' }],
      // A media file never comes as a page: no export would bring it.
      ['Untitled', { kind: 'lost', why: 'it links to a media file, which the import doesn’t bring as a page' }]
    ]);
    const [main] = checkPlan(state, planPostImport(state, src, '2026-12-14', { check: false }));
    expect(main.preview.items.slice(-4).map((it) => it.absentType ?? null)).toEqual(['letting_team', 'letting_team', null, null]);
    // The rest of the menu still comes.
    expect(main.preview.header).toMatchObject({ links: 6 });
  });

  it('never says a database or backup has none of a type, as it reads some items filtered out (#6203)', async () => {
    const xml = menuExport([...MENU_ITEMS, { id: 401, menu: 'main', order: 11, type: 'post_type', object: 'letting_team', objectId: 61 }]);
    const state = fresh();
    const src = await wordpressSource(readWxr(xml, 'export.xml'), {
      label: 'site.sql',
      pictures: folderLookup('/nowhere', '/nowhere'),
      pages: pagesOf(state),
      withPages: true,
      readFrom: 'dump'
    });
    expect(src.menus![0].items.at(-1)!.target).toEqual({
      kind: 'lost',
      why: 'it links to “letting_team” item 61, which is not in the export'
    });
    const backup = await wordpressSource(readWxr(xml, 'export.xml'), {
      label: 'site.wpress',
      pictures: folderLookup('/nowhere', '/nowhere'),
      pages: pagesOf(state),
      withPages: true,
      readFrom: 'backup'
    });
    expect(backup.menus![0].items.at(-1)!.target).toEqual(src.menus![0].items.at(-1)!.target);
  });

  it('keeps the type a block menu’s link names when its address can’t be kept either (#6203)', async () => {
    const link = (id: number, url: string) =>
      `<!-- wp:navigation-link {"label":"Adviser ${id}","type":"letting_team","id":${id},"url":"${url}","kind":"post-type"} /-->`;
    const xml = postsPageExport().replace(
      '</channel>',
      `${navigation(50, 'Header navigation', link(61, 'javascript:void(0)') + link(62, ''))}</channel>`
    );
    const src = await source(fresh(), readWxr(xml, 'export.xml'));
    const nav = src.menus!.find((m) => m.name === 'Header navigation')!;
    expect(nav.items.map((it) => it.target)).toEqual([
      { kind: 'lost', why: 'it links to “letting_team” item 61, and the export has no “letting_team” items', absentType: 'letting_team' },
      { kind: 'lost', why: 'it links to “letting_team” item 62, and the export has no “letting_team” items', absentType: 'letting_team' }
    ]);
  });

  it('says what the menus link to when an export has nothing else to import (#6203)', async () => {
    // An export whose posts and pages were all of the type it left out: only its menus are left.
    const xml = menuExport([{ id: 401, menu: 'main', order: 1, type: 'post_type', object: 'letting_team', objectId: 61 }]).replace(
      /<item>(?:(?!<\/item>)[\s\S])*?<wp:post_type><!\[CDATA\[(?:post|page)\]\]><\/wp:post_type>[\s\S]*?<\/item>/g,
      ''
    );
    const state = fresh();
    const src = await source(state, readWxr(xml, 'export.xml'));
    expect(src.posts).toEqual([]);
    const plan = planPostImport(state, src, '2026-12-14', { check: false });
    expect(plan.problems[0]).toMatch(
      /^export\.xml has no posts or pages to import\. Its menus link to “letting_team” items, and it has none of that type\. .*Can Export/
    );
  });

  it('never cuts a label between the halves of one character', () => {
    expect(clipLabel(`${'a'.repeat(9)}😀b`, 10)).toBe('a'.repeat(9));
    expect(clipLabel(`${'a'.repeat(8)}😀b`, 10)).toBe(`${'a'.repeat(8)}😀`);
  });

  it('counts menu items that are in no menu among what is left out', async () => {
    const orphan = menuExport([...MENU_ITEMS]).replaceAll(
      '<category domain="nav_menu" nicename="footer">',
      '<category domain="post_tag" nicename="footer">'
    );
    const src = await source(fresh(), readWxr(orphan, 'export.xml'));
    expect(src.menus?.map((m) => m.name)).toEqual(['Main']);
    expect(src.skipped).toContain('2 menu items: they are in no menu the import can bring.');
  });
});

describe('WordPress menus planned into the project (#3706)', () => {
  it('links each to the imported page, post and category, keeps custom links, and names what is left out', async () => {
    const state = fresh();
    const plan = planPostImport(state, await source(state), '2026-12-06', { check: false });
    const [main, footer] = checkPlan(state, plan);
    const about = plan.pages.find((p) => p.key === 'wp:2')!.pageId;
    const workshop = plan.posts.find((p) => p.key === 'wp:12')!.entryId;
    const spring = plan.posts.find((p) => p.key === 'wp:13')!.entryId;
    // Each link that stays shows where it goes on the website (#6220).
    expect(main.preview.items).toEqual([
      { label: 'Home', depth: 0, to: '/' },
      { label: 'About us', depth: 0, to: '/about-2/' },
      { label: 'Services', depth: 0 },
      { label: 'Winter workshop & tasting', depth: 1, to: '/blog/winter-workshop/' },
      { label: 'News', depth: 2, to: '/blog/category/news/' },
      { label: 'Old post', depth: 1, left: 'what it links to is in the trash or was never published' },
      { label: 'Shop', depth: 0, newTab: true, to: 'https://shop.example/' },
      { label: 'Summer plans', depth: 0, left: 'its post arrives as a draft' }
    ]);
    // The header holds one level under each link: the category shows under Services with the workshop.
    expect(main.preview.header).toEqual({ links: 6, flattened: 1 });
    expect(main.rows.header!.links).toEqual([
      { label: 'Home', link: { type: 'page', target: state.site.homePageId }, sub: false },
      { label: 'About us', link: { type: 'page', target: about }, sub: false },
      { label: 'Services', link: { type: 'none', target: '' }, sub: false },
      { label: 'Winter workshop & tasting', link: { type: 'entry', target: workshop }, sub: true },
      { label: 'News', link: { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'news' } }, sub: true },
      { label: 'Shop', link: { type: 'url', target: 'https://shop.example/', newTab: true }, sub: false }
    ]);
    expect(main.rows.header!.nodeId).toBe(headerMenu(state)!.node.id);
    expect(footer.rows.footer!.links.map((l) => [l.label, l.link])).toEqual([
      ['Contact', { type: 'email', target: 'hello@riverside.example' }],
      ['Spring menu', { type: 'entry', target: spring }]
    ]);
    // An export names no theme locations: where each goes is the author's to choose.
    expect([main.preview.suggested, footer.preview.suggested]).toEqual([undefined, undefined]);
  });

  it('puts a chosen menu in place of the header’s links in the import’s one change', async () => {
    const state = fresh();
    const plan = planPostImport(state, await source(state), '2026-12-06', { check: false });
    const [main] = checkPlan(state, plan);
    const ops = [
      ...planOperations(selectPlan(plan, 'skip'), new Map()),
      ...menuOperations(state, [{ part: 'header', rows: main.rows.header! }])
    ];
    const after = applyOperations(state, ops).state;
    expect((headerMenu(after)!.node.props.links as Array<{ label: string }>).map((l) => l.label)).toEqual([
      'Home',
      'About us',
      'Services',
      'Winter workshop & tasting',
      'News',
      'Shop'
    ]);
    // The footer is left as it was.
    expect(shellMenu(after, 'footer')!.node.props.links).toEqual(shellMenu(state, 'footer')!.node.props.links);
  });

  it('leaves out a link to a category no published post brings, and moves the links under it up', async () => {
    const state = fresh();
    // The posts filed under News are drafts here, so the website has no archive for it.
    const text = menuExport()
      .split('<item>')
      .map((it) => (/<wp:post_id>1[23]<\/wp:post_id>/.test(it) ? it.replace('<![CDATA[publish]]>', '<![CDATA[draft]]>') : it))
      .join('<item>');
    const plan = planPostImport(state, await source(state, readWxr(text, 'export.xml')), '2026-12-06', { check: false });
    const [main] = checkPlan(state, plan);
    expect(main.preview.items.filter((it) => it.left).map((it) => [it.label, it.left])).toEqual([
      ['Winter workshop & tasting', 'its post arrives as a draft'],
      ['News', 'no published post is filed under it, so the website has no archive for it'],
      ['Old post', 'what it links to is in the trash or was never published'],
      ['Summer plans', 'its post arrives as a draft']
    ]);
    expect(main.rows.header!.links.map((l) => [l.label, l.sub])).toEqual([
      ['Home', false],
      ['About us', false],
      ['Services', false],
      ['Shop', false]
    ]);
  });

  it('moves the links under a left-out link up to the link above it', async () => {
    const state = fresh();
    // The workshop post is a draft, so its link goes; News, under it, is still filed with the spring post.
    const text = menuExport()
      .split('<item>')
      .map((it) => (/<wp:post_id>12<\/wp:post_id>/.test(it) ? it.replace('<![CDATA[publish]]>', '<![CDATA[draft]]>') : it))
      .join('<item>');
    const plan = planPostImport(state, await source(state, readWxr(text, 'export.xml')), '2026-12-06', { check: false });
    const [main] = checkPlan(state, plan);
    expect(main.preview.items.find((it) => it.label === 'News')).toEqual({ label: 'News', depth: 2, to: '/blog/category/news/' });
    expect(main.rows.header!.links.map((l) => [l.label, l.sub])).toEqual([
      ['Home', false],
      ['About us', false],
      ['Services', false],
      ['News', true],
      ['Shop', false]
    ]);
    expect(main.preview.header).toEqual({ links: 5 });
    // The footer holds one list: News is a link of its own there.
    expect(main.rows.footer!.links.map((l) => l.label)).toContain('News');
  });

  it('can’t replace a menu’s links in content mode, which keeps the design as it is', async () => {
    const state = fresh();
    state.manifest.editingMode = 'content';
    const plan = planPostImport(state, await source(state), '2026-12-06', { check: false });
    const [main] = checkPlan(state, plan);
    expect(main.preview.header).toEqual({ refused: expect.stringContaining('part of the design') });
    expect(main.rows).toEqual({});
  });

  it('can’t go in a part whose menu is locked, or that holds fewer links', async () => {
    let state = fresh();
    const footer = shellMenu(state, 'footer')!;
    state = applyOperations(state, [
      { type: 'node.setLocked', owner: { kind: 'shell', id: 'footer' }, nodeId: footer.node.id, locked: true }
    ]).state;
    const plan = planPostImport(state, await source(state), '2026-12-06', { check: false });
    const [main] = checkPlan(state, plan);
    expect(main.preview.footer).toEqual({ refused: 'The footer’s menu is locked.' });
    expect(main.rows.footer).toBeUndefined();
  });
});

describe('the part of the site a menu’s theme locations suggest (#3706)', () => {
  it('suggests the header for a primary location and the footer for a footer one', () => {
    expect(
      suggestedParts([
        { id: '5', locations: ['primary'] },
        { id: '6', locations: ['footer'] },
        { id: '7', locations: ['social'] }
      ])
    ).toEqual(
      new Map([
        ['5', 'header'],
        ['6', 'footer']
      ])
    );
    expect(
      suggestedParts([
        { id: '5', locations: ['menu-1'] },
        { id: '6', locations: ['Footer_Menu'] }
      ])
    ).toEqual(
      new Map([
        ['5', 'header'],
        ['6', 'footer']
      ])
    );
  });

  it('suggests nothing where the locations leave it open', () => {
    // Two menus claim the header; one menu fills both parts.
    expect(
      suggestedParts([
        { id: '5', locations: ['primary'] },
        { id: '6', locations: ['main'] }
      ])
    ).toEqual(new Map());
    expect(suggestedParts([{ id: '5', locations: ['primary', 'footer'] }])).toEqual(new Map());
    expect(suggestedParts([{ id: '5', locations: [] }])).toEqual(new Map());
    // A menu in both parts claims the header too, so the other menu there isn't suggested for it.
    expect(
      suggestedParts([
        { id: '5', locations: ['primary', 'footer'] },
        { id: '6', locations: ['main'] }
      ])
    ).toEqual(new Map());
  });
});

describe('a block theme’s menus read from an export (#6220)', () => {
  const blockSite = () => readWxr(blockMenuExport(), 'export.xml');

  it('offers the published block menu by name before the classic menus a block theme never shows', async () => {
    const src = await source(fresh(), blockSite(), '23');
    expect(src.menus?.map((m) => [m.id, m.name, m.locations])).toEqual([
      ['wp_navigation:40', 'Header navigation', []],
      ['30', 'Main', []],
      ['31', 'Footer', []]
    ]);
    // The one with no link and the one never published are left out as WordPress's own data; the one read is not.
    const notImported = src.skipped.find((s) => s.includes('block theme navigation menu'));
    expect(notImported).toContain('2 block theme navigation menus (“Draft navigation” and “Spacer only”)');
    expect(notImported).not.toContain('Header navigation');
  });

  it('reads each link with its own words, nested as the submenu holds them, and points it at what the import brings', async () => {
    const src = await source(fresh(), blockSite(), '23');
    const menu = src.menus![0];
    expect(menu.items.map((it) => [it.label, it.parent ?? null, it.target.kind])).toEqual([
      ['Our notebook', null, 'index'],
      ['Breakfast plan', null, 'post'],
      ['About', null, 'page'],
      ['Bread recipe', '40-3', 'page'],
      ['News', '40-3', 'term'],
      ['Start', null, 'home'],
      ['Page list', null, 'lost'],
      ['Elsewhere', null, 'url']
    ]);
    // The old posts page is the blog's index here, and the post is the entry the import makes of it.
    expect(menu.items[0].target).toEqual({ kind: 'index', postType: 'post', postsPage: true });
    expect(menu.items[1].target).toMatchObject({ kind: 'post', postId: '15', key: expect.any(String) });
    expect(menu.items[2].target).toMatchObject({ kind: 'page', postId: '2', key: expect.any(String) });
    expect(menu.items[4].target).toEqual({ kind: 'term', taxonomy: 'categories', label: 'News', slug: 'news' });
    // The pages WordPress lists itself are to rebuild by hand: the review says so in their own row.
    expect(menu.items[6].target).toEqual({
      kind: 'lost',
      why: 'WordPress lists the site’s pages here as it shows each page: add a link to this menu for each page it should show'
    });
    expect(menu.items[7]).toMatchObject({ newTab: true, target: { kind: 'url', url: 'https://shop.example/' } });
  });

  it('reads the same block menu from what a review keeps of the site', async () => {
    const site = blockSite();
    const kept: WordPressSite = { ...keptSiteHeader(site), items: site.items.map((i) => keptItem(i)) };
    expect((await source(fresh(), kept, '23')).menus).toEqual((await source(fresh(), blockSite(), '23')).menus);
  });

  it('follows a link’s address when the export doesn’t hold what its ID names, and names a block it can’t keep', async () => {
    const xml = postsPageExport().replace(
      '</channel>',
      `${navigation(
        40,
        'Main',
        [
          '<!-- wp:navigation-link {"label":"Notes","type":"page","id":999,"url":"https://riverside.example/notes/","kind":"post-type"} /-->',
          '<!-- wp:navigation-link {"type":"page","id":24,"kind":"post-type"} /-->',
          '<!-- wp:group --><!-- wp:navigation-link {"label":"In a group","url":"#top"} /--><!-- /wp:group -->',
          '<!-- wp:search {"label":"Find"} /-->',
          '<!-- wp:acme/weather /-->'
        ].join('')
      )}</channel>`
    );
    const src = await source(fresh(), readWxr(xml, 'export.xml'));
    // Told apart from the classic menu of the same name.
    expect(src.menus?.map((m) => m.name)).toEqual(['Main (block theme)', 'Main', 'Footer']);
    expect(src.menus![0].items.map((it) => [it.label, it.target.kind])).toEqual([
      ['Notes', 'page'],
      // No words of its own: its page's title.
      ['Notes', 'page'],
      ['In a group', 'url'],
      ['Find', 'lost'],
      ['Weather', 'lost']
    ]);
    expect(src.menus![0].items[4].target).toEqual({
      kind: 'lost',
      why: 'WordPress makes it as it shows each page, so a menu here can’t hold it: rebuild it by hand'
    });
  });

  it('names a block menu WordPress fills itself as one to rebuild, not as a menu to place', async () => {
    // WordPress's default block menu lists the site's pages as it shows each page: it has no link of its own.
    const xml = menuExport().replace(
      '</channel>',
      `${navigation(40, 'Navigation', '<!-- wp:page-list /--><!-- wp:search /--><!-- wp:page-list /-->')}</channel>`
    );
    const src = await source(fresh(), readWxr(xml, 'export.xml'));
    expect(src.menus?.map((m) => m.name)).toEqual(['Main', 'Footer']);
    expect(src.skipped.filter((s) => s.includes('navigation menu'))).toEqual([
      'The block theme navigation menu “Navigation”: WordPress filled it as it showed each page (its page list and search), so it has no links of its own to bring. Rebuild what it showed in the header or footer by hand.'
    ]);
  });

  it('offers each block menu once, by an ID no other menu has', async () => {
    const one = '<!-- wp:home-link /-->';
    const xml = menuExport().replace(
      '</channel>',
      `${navigation(40, 'First', one)}${navigation(40, 'Again', one)}${navigation(41, 'Second', one)}</channel>`
    );
    const site = readWxr(xml, 'export.xml');
    // One with an ID no export gives (an altered file): never offered, so never a choice the commit can't send back.
    site.items.push({ ...site.items.find((i) => i.title === 'Second')!, id: '9'.repeat(30), title: 'Too long' });
    site.items.push({ ...site.items.find((i) => i.title === 'Second')!, id: '', title: 'No ID' });
    const src = await source(fresh(), site);
    expect(src.menus?.map((m) => [m.id, m.name])).toEqual([
      ['wp_navigation:40', 'First'],
      ['wp_navigation:41', 'Second'],
      ['30', 'Main'],
      ['31', 'Footer']
    ]);
    expect(src.skipped.join(' ')).toContain('3 block theme navigation menus (“Again”, “Too long” and “No ID”)');
  });

  it('names a link block whose settings can’t be read, and offers no menu of those alone', async () => {
    const xml = menuExport().replace('</channel>', `${navigation(40, 'Broken', '<!-- wp:navigation-link {"label":} /-->')}</channel>`);
    const src = await source(fresh(), readWxr(xml, 'export.xml'));
    expect(src.menus?.map((m) => m.name)).toEqual(['Main', 'Footer']);
    // Nothing in it could be read: it is left out as unread, not as one WordPress filled.
    expect(src.skipped.join(' ')).toContain('1 block theme navigation menu (“Broken”)');
    expect(src.skipped.join(' ')).not.toContain('WordPress filled it');
    const mixed = menuExport().replace(
      '</channel>',
      `${navigation(40, 'Mixed', '<!-- wp:navigation-link {"label":} /--><!-- wp:home-link /-->')}</channel>`
    );
    expect((await source(fresh(), readWxr(mixed, 'export.xml'))).menus![0].items.map((it) => [it.label, it.target])).toEqual([
      ['Untitled', { kind: 'lost', why: 'its settings in WordPress can’t be read' }],
      ['Home', { kind: 'home' }]
    ]);
    // A submenu whose settings can't be read still has its links read, under it.
    const submenu = menuExport().replace(
      '</channel>',
      `${navigation(40, 'Submenu', '<!-- wp:navigation-submenu {"label":} --><!-- wp:home-link /--><!-- /wp:navigation-submenu -->')}</channel>`
    );
    const [first] = (await source(fresh(), readWxr(submenu, 'export.xml'))).menus!;
    expect(first.items.map((it) => [it.label, it.parent ?? null, it.target.kind])).toEqual([
      ['Untitled', null, 'lost'],
      ['Home', '40-1', 'home']
    ]);
  });

  it('shows an in-page link’s anchor as where it goes', async () => {
    const state = fresh();
    const xml = menuExport().replace(
      '</channel>',
      `${navigation(40, 'Header', '<!-- wp:navigation-link {"label":"Top","url":"#top"} /-->')}</channel>`
    );
    const plan = planPostImport(state, await source(state, readWxr(xml, 'export.xml')), '2026-12-06', { check: false });
    const [block] = checkPlan(state, plan);
    expect(block.preview.items).toEqual([{ label: 'Top', depth: 0, to: '#top' }]);
  });

  it('offers no block menu whose links all lie past the most read of one', async () => {
    const xml = menuExport().replace(
      '</channel>',
      `${navigation(40, 'Long', `${'<!-- wp:page-list /-->'.repeat(500)}<!-- wp:home-link /-->`)}</channel>`
    );
    const src = await source(fresh(), readWxr(xml, 'export.xml'));
    expect(src.menus?.map((m) => m.name)).toEqual(['Main', 'Footer']);
    expect(src.skipped.join(' ')).toContain(
      'The block theme navigation menu “Long”: WordPress filled it as it showed each page (its page list)'
    );
  });

  it('names a block that wraps links as one to rebuild, and follows submenus as deep as they go', async () => {
    const deep = (n: number): string =>
      n
        ? `<!-- wp:navigation-submenu {"label":"Level ${n}","url":"#"} -->${deep(n - 1)}<!-- /wp:navigation-submenu -->`
        : '<!-- wp:home-link /-->';
    const xml = menuExport().replace(
      '</channel>',
      `<wp:tag><wp:term_id>3</wp:term_id><wp:tag_slug><![CDATA[bread]]></wp:tag_slug><wp:tag_name><![CDATA[Bread]]></wp:tag_name></wp:tag>${navigation(
        40,
        'Header',
        [
          '<!-- wp:acme/members-only --><!-- wp:navigation-link {"label":"Members","url":"https://riverside.example/members/"} /--><!-- /wp:acme/members-only -->',
          '<!-- wp:navigation-link {"label":"Tagged","type":"post_tag","id":3,"url":"https://riverside.example/tag/x/"} /-->',
          deep(10)
        ].join('')
      )}</channel>`
    );
    const items = (await source(fresh(), readWxr(xml, 'export.xml'))).menus![0].items;
    expect(items[0]).toMatchObject({ label: 'Members only', target: { kind: 'lost' } });
    expect(items.some((it) => it.label === 'Members')).toBe(false);
    // A tag by its own taxonomy's name is read as the editor's `tag` is.
    expect(items[1]).toMatchObject({ label: 'Tagged', target: { kind: 'term', taxonomy: 'tags', label: 'Bread', slug: 'bread' } });
    expect(items.at(-1)).toMatchObject({ label: 'Home', parent: items.at(-2)!.id, target: { kind: 'home' } });
    expect(items.filter((it) => it.label.startsWith('Level '))).toHaveLength(10);
  });

  it('reads a link to a grouping the import doesn’t bring the same from what a review keeps', async () => {
    const xml = menuExport()
      .replace(
        '</channel>',
        `<wp:term><wp:term_id>40</wp:term_id><wp:term_taxonomy><![CDATA[product_visibility]]></wp:term_taxonomy><wp:term_slug><![CDATA[featured]]></wp:term_slug><wp:term_name><![CDATA[Featured]]></wp:term_name></wp:term></channel>`
      )
      .replace(
        '</channel>',
        `${navigation(
          50,
          'Header',
          '<!-- wp:navigation-link {"label":"Loaves","type":"product_visibility","id":40,"url":"https://riverside.example/?product_visibility=featured/","kind":"taxonomy"} /-->'
        )}</channel>`
      );
    const site = readWxr(xml, 'export.xml');
    const fresh1 = (await source(fresh(), site)).menus![0];
    expect(fresh1.items[0].target).toEqual({ kind: 'lost', why: 'it links to the archive of a grouping the import doesn’t bring' });
    const kept: WordPressSite = { ...keptSiteHeader(site), items: site.items.map((i) => keptItem(i)) };
    expect((await source(fresh(), kept)).menus![0]).toEqual(fresh1);
  });

  it('leaves out, unchanged, a block menu whose blocks can’t be read', async () => {
    const xml = menuExport().replace('</channel>', `${navigation(40, 'Header', '<p>Not blocks</p>')}</channel>`);
    const src = await source(fresh(), readWxr(xml, 'export.xml'));
    expect(src.menus?.map((m) => m.name)).toEqual(['Main', 'Footer']);
    expect(src.skipped.join(' ')).toContain('1 block theme navigation menu (“Header”)');
  });
});
