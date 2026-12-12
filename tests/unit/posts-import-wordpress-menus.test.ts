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

const fresh = () => createStarterState('business', 'Riverside Bakery', false);
const pagesOf = (state: ProjectState) => Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));

async function source(state: ProjectState, site: WordPressSite = readWxr(menuExport(), 'export.xml')): Promise<ParsedSource> {
  return wordpressSource(site, {
    label: 'export.xml',
    pictures: folderLookup('/nowhere', '/nowhere'),
    pages: pagesOf(state),
    withPages: true,
    readFrom: 'export'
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
    expect(main.preview.items).toEqual([
      { label: 'Home', depth: 0 },
      { label: 'About us', depth: 0 },
      { label: 'Services', depth: 0 },
      { label: 'Winter workshop & tasting', depth: 1 },
      { label: 'News', depth: 2 },
      { label: 'Old post', depth: 1, left: 'what it links to is in the trash or was never published' },
      { label: 'Shop', depth: 0, newTab: true },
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
    const ops = [...planOperations(selectPlan(plan, 'skip'), new Map()), ...menuOperations(state, { header: main.rows.header })];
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
    expect(main.preview.items.find((it) => it.label === 'News')).toEqual({ label: 'News', depth: 2 });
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
