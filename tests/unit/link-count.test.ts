/**
 * Counting clicks on a chosen link (#3614): a web address or a document link marked `count` (with an event name, or
 * none for the link's own words) is stored as such through every edit that carries links, written in the text form
 * after its destination, read back from the page's anchors, and rendered with `data-siteorigin-event` on the published site,
 * whose head holds the script that records the click (generator/link-events.ts, its browser test beside this one).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { createRawSnippet, type Component } from 'svelte';
import { afterAll, describe, expect, it } from 'vitest';
import type { AssetRecord, LinkValue, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { countable, countsLinks, linkCount, linkEventProblem, sameCount, withCount, LINK_EVENT_MAX } from '@shared/link-count';
import { linkTitle } from '@shared/link-rel';
import { linkFromTarget, linkTokens, parseRichText, richTextToMarkdown } from '@shared/richtext';
import { blocksFromDom } from '@shared/richtext-tree';
import { EVENT_SERVICES, eventServices, INTEGRATIONS } from '@shared/integrations';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { normalizeLink, normalizeRichText } from '@engine/values';
import { generateProject, publishedHead, resolveLink } from '@generator/index';
import { linkEventsScript, recordsEvents } from '@generator/link-events';
import { ACTION_SVELTE, linkSvelte } from '@generator/runtime-files';
import { CONSENT_TEMPLATE_IDS } from '@generator/privacy-consent';
import { linkAt, pasteEdit, setLink, typedLink } from '../../src/renderer/src/lib/richtext-commands';
import { richDom } from '../../src/renderer/src/lib/richtext';
import { articleLinks } from '../../src/renderer/src/lib/article-links';
import { removeRendered, serverHtml } from './generated-site';

const fresh = () => createStarterState('business', 'Test Studio', false);
const blank = () => createStarterState('blank', 'Riverside Studio', false);
const aboutOf = (s: ProjectState) => Object.values(s.pages).find((p) => p.title === 'About')!;
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const SHOP = 'https://shop.example/';
const PDF: AssetRecord = {
  id: 'a_menu',
  name: 'Menu',
  file: 'static/assets/menu-1a2b3c4d.pdf',
  mime: 'application/pdf',
  bytes: 10,
  hash: 'h3',
  kind: 'document',
  createdAt: '2026-01-01T00:00:00.000Z'
};
const LAYOUT = 'src/routes/+layout.svelte';
afterAll(removeRendered);

/** Home with a placed code component that draws its own anchors, without the attribute that counts a click. */
function ownAnchors() {
  const source = `<script>\n\tlet { cta, links = [] } = $props();\n</script>\n\n<nav>\n\t<a href={cta?.href}>Go</a>\n\t{#each links as item (item.id)}<a href={item.link?.href}>{item.label}</a>{/each}\n</nav>\n`;
  const none = { type: 'none', target: '' };
  const properties = {
    cta: { type: 'link', label: 'Action link', default: none },
    links: {
      type: 'list',
      label: 'Links',
      itemLabel: 'Link',
      fields: { label: { type: 'string', label: 'Label', default: 'Page' }, link: { type: 'link', label: 'Destination', default: none } },
      default: [
        { label: 'Home', link: { type: 'url', target: 'https://home.example/' } },
        { label: 'Blog', link: { type: 'url', target: 'https://blog.example/' } }
      ]
    }
  };
  const s = blank();
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const made = applyOperations(s, [{ type: 'component.createCode', name: 'Own anchors', source, properties } as EditOperation]);
  const placed = applyOperations(made.state, [
    { type: 'node.insert', owner, parentId: null, index: 0, definitionId: made.results[0].definitionId } as EditOperation
  ]);
  const node = placed.results[0].nodeId as string;
  const rows = (placed.state.pages[owner.id].nodes[node] as unknown as { props: { links: Array<{ id: string }> } }).props.links;
  return { s: placed.state, owner, node, rows };
}

describe('a link’s count as an edit sends it', () => {
  const s = fresh();

  it('is kept on a web address and a document, with its name as one line, or none for the link’s words', () => {
    expect(normalizeLink({ type: 'url', target: SHOP, count: {} }, s, 'Link')).toEqual({ type: 'url', target: SHOP, count: {} });
    expect(
      normalizeLink({ type: 'url', target: SHOP, newTab: true, rel: ['sponsored'], count: { event: '  Book\n a   call ' } }, s, 'Link')
    ).toEqual({ type: 'url', target: SHOP, newTab: true, rel: ['sponsored'], count: { event: 'Book a call' } });
    expect(normalizeLink({ type: 'url', target: SHOP, count: true }, s, 'Link')).toEqual({ type: 'url', target: SHOP, count: {} });
    expect(normalizeLink({ type: 'url', target: SHOP, count: { event: '   ' } }, s, 'Link')).toEqual({
      type: 'url',
      target: SHOP,
      count: {}
    });
    const withPdf = { ...s, assets: { ...s.assets, assets: { ...s.assets.assets, a_menu: PDF } } };
    expect(normalizeLink({ type: 'document', target: 'a_menu', count: { event: 'Menu' } }, withPdf, 'Link')).toEqual({
      type: 'document',
      target: 'a_menu',
      count: { event: 'Menu' }
    });
    expect(resolveLink({ type: 'document', target: 'a_menu', count: {} }, { state: withPdf })).toEqual({
      href: '/assets/menu-1a2b3c4d.pdf',
      download: expect.any(String),
      event: ''
    });
    // Left out, or off, it is not counted.
    for (const off of [undefined, null, false])
      expect(normalizeLink({ type: 'url', target: SHOP, count: off }, s, 'Link'), String(off)).toEqual({ type: 'url', target: SHOP });
  });

  it('goes when the link no longer leads off the site or to a file', () => {
    const about = aboutOf(s);
    expect(normalizeLink({ type: 'page', target: about.id, count: { event: 'About' } }, s, 'Link')).toEqual({
      type: 'page',
      target: about.id
    });
    expect(normalizeLink({ type: 'email', target: 'hi@example.com', count: {} }, s, 'Link')).toEqual({
      type: 'email',
      target: 'hi@example.com'
    });
    expect(normalizeLink({ type: 'tel', target: '+1 555 0100', count: {} }, s, 'Link')).toEqual({ type: 'tel', target: '+1 555 0100' });
    expect(normalizeLink({ type: 'none', target: '', count: {} }, s, 'Link')).toEqual({ type: 'none', target: '' });
  });

  it('refuses a count it cannot read, and a name no report could show, saying why', () => {
    for (const count of ['yes', 1, [], { name: 'Book' }, { event: 5 }, { event: 'Book', extra: true }])
      expect(() => normalizeLink({ type: 'url', target: SHOP, count }, s, 'Link'), JSON.stringify(count)).toThrow(/count is \{ event\?/);
    expect(() => normalizeLink({ type: 'url', target: SHOP, count: { event: 'x'.repeat(LINK_EVENT_MAX + 1) } }, s, 'Link')).toThrow(
      /at most 50 characters/
    );
    expect(() => normalizeLink({ type: 'url', target: SHOP, count: { event: 'Book\u0007' } }, s, 'Link')).toThrow(/control characters/);
    // Fifty is fine, however it was spaced.
    expect(normalizeLink({ type: 'url', target: SHOP, count: { event: ` ${'x'.repeat(LINK_EVENT_MAX)} ` } }, s, 'Link')).toEqual({
      type: 'url',
      target: SHOP,
      count: { event: 'x'.repeat(LINK_EVENT_MAX) }
    });
  });

  it('never refuses an edit over a count a hand edit left on a link it sends back as it was', () => {
    // Rich text sends every link back with each edit of its words: what a count says is read, as a rel is.
    const text = [{ type: 'p', spans: [{ text: 'Shop', link: { type: 'url', target: SHOP, count: { event: 7 } } }, { text: ' now' }] }];
    expect(normalizeRichText(text, s, 'Body')).toEqual([
      { type: 'p', spans: [{ text: 'Shop', link: { type: 'url', target: SHOP, count: {} } }, { text: ' now' }] }
    ]);
    expect(
      normalizeRichText([{ type: 'p', spans: [{ text: 'Shop', link: { type: 'url', target: SHOP, count: 'yes' } }] }], s, 'Body')
    ).toEqual([{ type: 'p', spans: [{ text: 'Shop', link: { type: 'url', target: SHOP } }] }]);
    // An item's other field is edited around a link kept as it is stored.
    let state = fresh();
    const page = Object.values(state.pages).find((pg) =>
      Object.values(pg.nodes).some((n) => n.kind === 'instance' && n.definitionId === 'foundation.features.grid')
    )!;
    const node = Object.values(page.nodes).find(
      (n) => n.kind === 'instance' && n.definitionId === 'foundation.features.grid'
    ) as unknown as { id: string; props: { items: Array<{ id: string; link: LinkValue; title: string }> } };
    const item = node.props.items[0];
    const owner = { kind: 'page' as const, id: page.id };
    const long = { type: 'url' as const, target: SHOP, count: { event: 'x'.repeat(LINK_EVENT_MAX + 1) } };
    (state.pages[page.id].nodes[node.id] as unknown as typeof node).props.items[0].link = long;
    state = run(state, {
      type: 'instance.setProp',
      owner,
      nodeId: node.id,
      prop: 'items',
      itemId: item.id,
      field: 'title',
      value: 'Kitchens'
    } as EditOperation);
    expect((state.pages[page.id].nodes[node.id] as unknown as typeof node).props.items[0]).toMatchObject({ title: 'Kitchens', link: long });
    // Written, it is checked.
    expect(() =>
      run(state, {
        type: 'instance.setProp',
        owner,
        nodeId: node.id,
        prop: 'items',
        itemId: item.id,
        field: 'link',
        value: { ...long, count: { event: 'y'.repeat(LINK_EVENT_MAX + 1) } }
      } as EditOperation)
    ).toThrow(/at most 50 characters/);
  });

  it('is refused on a link a component draws itself, which carries no name to count', () => {
    const { s: placed, owner, node, rows } = ownAnchors();
    let state = placed;
    const set = (prop: string, value: unknown, extra: object = {}) =>
      applyOperations(state, [{ type: 'instance.setProp', owner, nodeId: node, prop, value, ...extra } as EditOperation]);
    expect(() => set('cta', { type: 'url', target: SHOP, count: {} })).toThrow(
      /draws its own links, so a click on one cannot be counted yet/
    );
    expect(() => set('links', { type: 'url', target: SHOP, count: { event: 'Menu' } }, { itemId: rows[0].id, field: 'link' })).toThrow(
      /cannot be counted yet/
    );
    expect(() =>
      applyOperations(state, [
        {
          type: 'instance.listInsert',
          owner,
          nodeId: node,
          prop: 'links',
          item: { label: 'Shop', link: { type: 'url', target: SHOP, count: {} } }
        } as EditOperation
      ])
    ).toThrow(/cannot be counted yet/);
    // The same link without a count is fine.
    state = set('cta', { type: 'url', target: SHOP }).state;
    expect((state.pages[owner.id].nodes[node] as unknown as { props: { cta: unknown } }).props.cta).toEqual({ type: 'url', target: SHOP });
    // One a hand edit left stays through an edit of the list, wherever its row goes, and another row never takes it.
    const counted = { type: 'url' as const, target: SHOP, count: { event: 'Menu' } };
    const list = (state.pages[owner.id].nodes[node] as unknown as { props: { links: Array<{ id: string; label: string; link: unknown }> } })
      .props.links;
    list[0].link = counted;
    const moved = [...list.slice(1), list[0]];
    const after = (
      set('links', moved).state.pages[owner.id].nodes[node] as unknown as { props: { links: Array<{ id: string; link: unknown }> } }
    ).props.links;
    expect([after.at(-1)!.id, after.at(-1)!.link]).toEqual([list[0].id, counted]);
    expect(() => set('links', [...list, { ...list[0], id: 'i_copyrow1', label: 'Copy' }])).toThrow(/cannot be counted yet/);
  });

  it('is kept on the Foundation header’s action, notice and menu links, and its published anchors carry it', async () => {
    let state = fresh();
    const owner = { kind: 'shell' as const, id: 'header' };
    const header = Object.values(state.site.shell.header.nodes).find((n) => n.kind === 'instance')!;
    expect(header).toMatchObject({ definitionId: 'foundation.shell.header' });
    const rows = (header.props as { links: Array<{ id: string }> }).links;
    const set = (prop: string, value: unknown, extra: object = {}) =>
      ({ type: 'instance.setProp', owner, nodeId: header.id, prop, value, ...extra }) as EditOperation;
    state = run(
      state,
      set('ctaLabel', 'Book'),
      set('ctaLink', { type: 'url', target: 'https://book.example/', count: { event: 'Book a call' } }),
      set('notice', 'Spring sale on now'),
      set('noticeLabel', 'Shop the sale'),
      set('noticeLink', { type: 'url', target: SHOP, count: {} }),
      set('links', { type: 'url', target: 'https://menu.example/', count: { event: 'Menu' } }, { itemId: rows[0].id, field: 'link' }),
      // A submenu link, under the first.
      {
        type: 'instance.listInsert',
        owner,
        nodeId: header.id,
        prop: 'links',
        index: 1,
        item: { label: 'Deep', link: { type: 'url', target: 'https://deep.example/', count: {} }, sub: true }
      } as EditOperation
    );
    const props = (
      state.site.shell.header.nodes[header.id] as unknown as {
        props: Record<string, unknown> & { links: Array<{ link: unknown; sub?: boolean }> };
      }
    ).props;
    expect(props.links[1].sub).toBe(true);
    expect([props.ctaLink, props.noticeLink, props.links[0].link, props.links[1].link]).toEqual([
      { type: 'url', target: 'https://book.example/', count: { event: 'Book a call' } },
      { type: 'url', target: SHOP, count: {} },
      { type: 'url', target: 'https://menu.example/', count: { event: 'Menu' } },
      { type: 'url', target: 'https://deep.example/', count: {} }
    ]);
    const layout = await serverHtml(generateProject(state), 'link-count-header-', LAYOUT, false, {
      children: createRawSnippet(() => ({ render: () => '<main></main>' }))
    });
    const anchor = (href: string) => {
      const found = layout.match(new RegExp(`<a [^>]*href="${href.replace(/[.?/]/g, '\\$&')}"[^>]*>`, 'g')) ?? [];
      expect(found, href).toHaveLength(1);
      return found[0]!.match(/data-siteorigin-event="([^"]*)"/)?.[1] ?? null;
    };
    expect([anchor('https://book.example/'), anchor(SHOP), anchor('https://menu.example/'), anchor('https://deep.example/')]).toEqual([
      'Book a call',
      '',
      'Menu',
      ''
    ]);
    // A link that is not counted carries no mark.
    expect(layout).toMatch(/<a [^>]*class="[^"]*so-header__link/);
    expect(layout.match(/data-siteorigin-event=/g)).toHaveLength(4);
  });

  it('is refused on a form’s redirect, which is no link on the page, and kept in the words beside it', () => {
    let state = fresh();
    const owner = { kind: 'page' as const, id: state.site.homePageId };
    const placed = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'contact.form' } as EditOperation]);
    state = placed.state;
    const nodeId = placed.results.at(-1)!.nodeId as string;
    expect(state.pages[owner.id].nodes[nodeId]).toMatchObject({ definitionId: 'foundation.contact.form' });
    const set = (prop: string, value: unknown) =>
      applyOperations(state, [{ type: 'instance.setProp', owner, nodeId, prop, value } as EditOperation]);
    expect(() => set('redirect', { type: 'url', target: SHOP, count: {} })).toThrow(/cannot be counted yet/);
    state = set('privacyNotice', `Read [our policy](${SHOP} "count=Policy").`).state;
    expect(
      JSON.stringify((state.pages[owner.id].nodes[nodeId] as unknown as { props: { privacyNotice: unknown } }).props.privacyNotice)
    ).toContain('"count":{"event":"Policy"}');
    // A field of words beside a link field is no rich text: the link is still the component's own to draw.
    (state.components['foundation.contact.form'].properties as Record<string, unknown>).cta = {
      type: 'object',
      label: 'Call to action',
      fields: {
        text: { type: 'string', label: 'Words', default: '' },
        link: { type: 'link', label: 'Link', default: { type: 'none', target: '' } }
      },
      default: { text: '', link: { type: 'none', target: '' } }
    };
    expect(() => set('cta', { text: 'Book', link: { type: 'url', target: SHOP, count: {} } })).toThrow(/cannot be counted yet/);
    expect(set('cta', { text: 'Book', link: { type: 'url', target: SHOP } }).state.pages[owner.id].nodes[nodeId]).toMatchObject({
      props: { cta: { text: 'Book', link: { type: 'url', target: SHOP } } }
    });
  });

  it('reads a count sent back as it was while the rest of its link changes, and checks one that changes', () => {
    let state = blank();
    const owner = { kind: 'page' as const, id: state.site.homePageId };
    const r = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, primitive: 'button', text: 'Book' }]);
    state = r.state;
    const nodeId = r.results.at(-1)!.nodeId as string;
    const long = { event: ` ${'x'.repeat(LINK_EVENT_MAX + 1)}` };
    (state.pages[owner.id].nodes[nodeId] as { link?: LinkValue }).link = { type: 'url', target: SHOP, count: long };
    const set = (value: unknown) =>
      applyOperations(state, [{ type: 'node.setContent', owner, nodeId, field: 'link', value } as EditOperation]);
    const linked = (value: unknown) => (set(value).state.pages[owner.id].nodes[nodeId] as { link?: LinkValue }).link;
    expect(linked({ type: 'url', target: 'https://other.example/', newTab: true, count: long })).toEqual({
      type: 'url',
      target: 'https://other.example/',
      newTab: true,
      count: {}
    });
    // As the link field sends it, its name's spacing made tidy.
    expect(linked({ type: 'url', target: 'https://other.example/', count: { event: 'x'.repeat(LINK_EVENT_MAX + 1) } })).toEqual({
      type: 'url',
      target: 'https://other.example/',
      count: {}
    });
    expect(() => set({ type: 'url', target: SHOP, count: { event: 'y'.repeat(LINK_EVENT_MAX + 1) } })).toThrow(/at most 50 characters/);
    // Only a name's spacing is forgiven: a count of another shape is checked, whatever it says.
    (state.pages[owner.id].nodes[nodeId] as { link?: LinkValue }).link = { type: 'url', target: SHOP, count: { event: 'Book' } };
    for (const count of [[], { event: 'Book', extra: true }, { event: 'Book', name: 'Book' }])
      expect(() => set({ type: 'url', target: SHOP, count }), JSON.stringify(count)).toThrow(/count is \{ event\?/);
    expect(linked({ type: 'url', target: SHOP, count: { event: ' Book ' } })).toEqual({
      type: 'url',
      target: SHOP,
      count: { event: 'Book' }
    });
    (state.pages[owner.id].nodes[nodeId] as { link?: LinkValue }).link = { type: 'url', target: SHOP, count: {} };
    expect(() => set({ type: 'url', target: SHOP, count: [] })).toThrow(/count is \{ event\?/);
  });

  it('survives an operation’s own validation, which keeps only the fields it declares, and is checked there', () => {
    const op = {
      type: 'component.upsert',
      name: 'Booking button',
      description: 'One counted link.',
      category: 'conversion',
      properties: {},
      nodes: [
        { kind: 'element', id: 'root', tag: 'div', children: ['book'] },
        { kind: 'link', id: 'book', link: { type: 'url', target: SHOP, count: { event: 'Book a call' } }, label: 'Book' }
      ]
    };
    const checked = validateOperation(op);
    expect(checked.ok).toBe(true);
    const nodes = (checked as { op: { nodes: Array<{ id: string; link?: unknown }> } }).op.nodes;
    expect(nodes.find((n) => n.id === 'book')!.link).toEqual({ type: 'url', target: SHOP, count: { event: 'Book a call' } });
    const withLink = (link: unknown) => validateOperation({ ...op, nodes: [op.nodes[0], { ...op.nodes[1], link }] }).ok;
    expect(withLink({ type: 'url', target: SHOP, count: {} })).toBe(true);
    expect(withLink({ type: 'url', target: SHOP, count: { event: 'x'.repeat(LINK_EVENT_MAX + 1) } })).toBe(false);
    expect(withLink({ type: 'url', target: SHOP, count: { name: 'Book' } })).toBe(false);
  });

  it('is applied and taken off like any edit of the link', () => {
    let state = blank();
    const owner = { kind: 'page' as const, id: state.site.homePageId };
    const r = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, primitive: 'button', text: 'Book' }]);
    state = r.state;
    const nodeId = r.results.at(-1)!.nodeId as string;
    const set = (value: unknown) => (state = run(state, { type: 'node.setContent', owner, nodeId, field: 'link', value } as EditOperation));
    const link = () => (state.pages[owner.id].nodes[nodeId] as { link?: LinkValue }).link;
    set({ type: 'url', target: SHOP, count: { event: 'Book a call' } });
    expect(link()).toEqual({ type: 'url', target: SHOP, count: { event: 'Book a call' } });
    set({ type: 'url', target: SHOP });
    expect(link()).toEqual({ type: 'url', target: SHOP });
  });
});

describe('the stored count', () => {
  it('is the same as another while both are off, or on under one name however it is spaced', () => {
    expect([sameCount(undefined, null), sameCount({}, {}), sameCount({ event: 'Book  now' }, { event: ' Book now' })]).toEqual([
      true,
      true,
      true
    ]);
    expect([sameCount({}, undefined), sameCount({ event: 'Book' }, {}), sameCount({ event: 'Book' }, { event: 'book' })]).toEqual([
      false,
      false,
      false
    ]);
  });

  it('is read for what the site can use, whatever a hand edit left', () => {
    expect(linkCount({ type: 'url', target: SHOP, count: { event: ' A  b ' } })).toEqual({ event: 'A b' });
    expect(linkCount({ type: 'url', target: SHOP, count: {} })).toEqual({});
    // A name it cannot use counts under the link's words; a count that is no object, and any other kind of link, none.
    expect(linkCount({ type: 'url', target: SHOP, count: { event: 7 } })).toEqual({});
    expect(linkCount({ type: 'url', target: SHOP, count: { event: 'x'.repeat(60) } })).toEqual({});
    expect(linkCount({ type: 'url', target: SHOP, count: 'yes' })).toBeUndefined();
    expect(linkCount({ type: 'url', target: SHOP, count: [] })).toBeUndefined();
    expect(linkCount({ type: 'page', target: 'p', count: {} })).toBeUndefined();
    expect(linkCount(null)).toBeUndefined();
    expect([countable('url'), countable('document'), countable('page'), countable('entry'), countable('email')]).toEqual([
      true,
      true,
      false,
      false,
      false
    ]);
  });

  it('is set and taken off a link, and lets go when the link changes kind', () => {
    expect(withCount({ type: 'url', target: SHOP }, { event: ' Go ' })).toEqual({ type: 'url', target: SHOP, count: { event: 'Go' } });
    expect(withCount({ type: 'url', target: SHOP, count: { event: 'Go' } }, undefined)).toEqual({ type: 'url', target: SHOP });
    expect(withCount({ type: 'page', target: 'p' }, {})).toEqual({ type: 'page', target: 'p' });
    expect(linkEventProblem('')).toBeNull();
    expect(linkEventProblem('Book a call')).toBeNull();
  });
});

describe('which components offer a count for their links', () => {
  it('is every one built in the editor, and code that draws its links with the site’s Link or the attribute, the Foundation header’s own anchors among them', () => {
    expect(countsLinks({})).toBe(true);
    expect(countsLinks({ source: `<script>import SoLink from '../runtime/Link.svelte';</script>` })).toBe(true);
    expect(countsLinks({ source: '<a href={link.href} data-siteorigin-event={link.event}>Go</a>' })).toBe(true);
    expect(countsLinks({ source: '<a href={link.href}>Go</a>' })).toBe(false);
    // RichText draws the links in its words with the site's Link, never a link field's.
    const prose = { source: `<script>import SoRichText from '../runtime/RichText.svelte';</script><a href={cta.href}>Go</a>` };
    expect([countsLinks(prose), countsLinks(prose, true)]).toEqual([false, true]);
    const pack = JSON.parse(readFileSync(resolve('resources/packs/foundation/pack.json'), 'utf8')) as {
      components: Array<{ id: string; source?: string; properties: unknown }>;
    };
    // Every Foundation section draws its links with the site's Link, and the header writes the attribute on its own
    // anchors, but for a form's redirect, which is no link on the page; all of their rich text does.
    const has = (type: string) => pack.components.filter((c) => JSON.stringify(c.properties).includes(`"type":"${type}"`));
    expect([has('link').length, has('richtext').length]).toEqual([expect.any(Number), expect.any(Number)]);
    expect(has('link').length + has('richtext').length).toBeGreaterThan(20);
    expect(
      has('link')
        .filter((c) => !countsLinks(c))
        .map((c) => c.id)
    ).toEqual(['foundation.contact.form', 'foundation.block.signup']);
    expect(countsLinks(pack.components.find((c) => c.id === 'foundation.shell.header')!)).toBe(true);
    expect(
      has('richtext')
        .filter((c) => !countsLinks(c, true))
        .map((c) => c.id)
    ).toEqual([]);
  });
});

describe('a count in the text form', () => {
  const s = fresh();
  const about = aboutOf(s);
  const norm = (v: string) => normalizeRichText(v, s, 'Body');
  const p = (...spans: unknown[]) => ({ type: 'p', spans });

  it('is read after the destination, alone or after "new tab" and "rel=", with or without a name', () => {
    expect(norm(`[shop](${SHOP} "count")`)).toEqual([p({ text: 'shop', link: { type: 'url', target: SHOP, count: {} } })]);
    expect(norm(`[shop](${SHOP} "count=Book a call")`)).toEqual([
      p({ text: 'shop', link: { type: 'url', target: SHOP, count: { event: 'Book a call' } } })
    ]);
    expect(norm(`[shop](${SHOP} "new tab count")`)).toEqual([
      p({ text: 'shop', link: { type: 'url', target: SHOP, newTab: true, count: {} } })
    ]);
    expect(norm(`[shop](${SHOP} "rel=sponsored count=Paid")`)).toEqual([
      p({ text: 'shop', link: { type: 'url', target: SHOP, rel: ['sponsored'], count: { event: 'Paid' } } })
    ]);
    expect(norm(`[shop](${SHOP} "new tab rel=ugc count=Say \\"hi\\" \\\\ bye")`)).toEqual([
      p({ text: 'shop', link: { type: 'url', target: SHOP, newTab: true, rel: ['ugc'], count: { event: 'Say "hi" \\ bye' } } })
    ]);
    // A page of the site is never counted.
    expect(norm(`[about](${about.route} "count=About")`)).toEqual([p({ text: 'about', link: { type: 'page', target: about.id } })]);
  });

  it('leaves anything else written there as text, and refuses a name no report could show', () => {
    for (const v of [
      `[shop](${SHOP} "count=")`,
      `[shop](${SHOP} "count rel=ugc")`,
      `[shop](${SHOP} "count new tab")`,
      `[shop](${SHOP} "counted")`,
      `[shop](${SHOP} "count=a"b")`
    ])
      expect(norm(v), v).toEqual([p({ text: v })]);
    expect(() => norm(`[shop](${SHOP} "count=${'x'.repeat(LINK_EVENT_MAX + 1)}")`)).toThrow(/at most 50 characters/);
  });

  it('comes back as it was written, every option in its order', () => {
    const text = `[**Book**](${SHOP} "new tab rel=sponsored count=Book a call")[*now*](${SHOP} "new tab rel=sponsored count") and [the "menu"](https://menu.example/ "count=The \\"menu\\"")`;
    const blocks = norm(text);
    expect(blocks[0]).toMatchObject({
      spans: [{ link: { count: { event: 'Book a call' } } }, { link: { count: {} } }, {}, { link: { count: { event: 'The "menu"' } } }]
    });
    expect(richTextToMarkdown(blocks, s.pages)).toBe(text);
    expect(normalizeRichText(richTextToMarkdown(blocks, s.pages), s, 'Body')).toEqual(blocks);
    expect(linkTitle(false, [], { event: 'a\\b' })).toBe(' "count=a\\\\b"');
  });

  it('is found in a line as the parser reads it, and handed to what reads the destination', () => {
    const tokens = linkTokens(`a [b](${SHOP} "count") [c](${SHOP} "count=Go") [d](${SHOP} "new tab")`, (t, n, r, c) =>
      c ? linkFromTarget(t, s.pages, n, r) : null
    );
    expect(tokens.map((t) => t.count)).toEqual([{}, { event: 'Go' }]);
  });

  it('is kept by a reader that knows nothing of it, as pasting beside a counted link reads the line', () => {
    const plain = (text: string) => parseRichText(text, { markdown: true, link: (t, n, r) => linkFromTarget(t, s.pages, n, r) });
    expect(plain(`[shop](${SHOP} "count=Shop")`)).toEqual([
      p({ text: 'shop', link: { type: 'url', target: SHOP, count: { event: 'Shop' } } })
    ]);
    expect(plain(`[about](${about.route} "count")`)).toEqual([p({ text: 'about', link: { type: 'page', target: about.id } })]);
    const text = `[Shop](${SHOP} "count=Shop") and `;
    const pasted = pasteEdit(
      { text, start: text.length, end: text.length },
      [{ type: 'p', spans: [{ text: 'bold', strong: true }] }],
      s.pages
    );
    expect(pasted && text.slice(0, pasted.edit.from) + pasted.edit.insert + text.slice(pasted.edit.to)).toBe(
      `[Shop](${SHOP} "count=Shop") and **bold**`
    );
  });

  it('keeps a name’s quote marks, backslashes, asterisks, pipes and backticks inside bold words, a table’s cell and beside code, and any other backslash as written', () => {
    const link = { type: 'url' as const, target: SHOP, count: { event: 'Plan**B | "C" \\ D' } };
    const written = richTextToMarkdown([p({ text: 'shop', link })] as never, s.pages);
    expect(written).toBe(`[shop](${SHOP} "count=Plan\\*\\*B \\| \\"C\\" \\\\ D")`);
    expect(normalizeRichText(written, s, 'Body')).toEqual([p({ text: 'shop', link })]);
    // Inside bold words, its asterisks never end them.
    expect(norm(`**See [shop](${SHOP} "count=Plan\\*\\*B")**`)).toEqual([
      p(
        { text: 'See', strong: true },
        { text: ' ' },
        { text: 'shop', strong: true, link: { type: 'url', target: SHOP, count: { event: 'Plan**B' } } }
      )
    ]);
    // In a table's cell, its pipe never ends the cell.
    const articles = (v: string) =>
      parseRichText(v, { markdown: true, articles: true, link: (t, n, r) => linkFromTarget(t, s.pages, n, r) });
    const table = [
      {
        type: 'table',
        head: true,
        rows: [
          [[{ text: 'Where' }], [{ text: 'Go' }]],
          [[{ text: 'North' }], [{ text: 'shop', link }]]
        ]
      }
    ];
    expect(articles(richTextToMarkdown(table as never, s.pages))).toEqual(table);
    // Nor does a backtick in it start code that hides the end of the bold words around it.
    const ticked = { type: 'url' as const, target: SHOP, count: { event: 'Plan`B' } };
    const ticks = [
      p(
        { text: 'See', strong: true },
        { text: ' ' },
        { text: 'Shop', strong: true, link: ticked },
        { text: ' and ' },
        { text: 'code', code: true }
      )
    ];
    expect(articles(`**See [Shop](${SHOP} "count=Plan\\\`B")** and \`code\``)).toEqual(ticks);
    expect(articles(richTextToMarkdown(ticks as never, s.pages))).toEqual(ticks);
    // A backslash before anything else is the name's own.
    expect(norm(`[x](${SHOP} "count=C:\\menu")`)).toEqual([
      p({ text: 'x', link: { type: 'url', target: SHOP, count: { event: 'C:\\menu' } } })
    ]);
  });
});

describe('the rich text link field', () => {
  const s = fresh();
  const at = (marked: string) => {
    const start = marked.indexOf('|');
    return { text: marked.replace('|', ''), start, end: start };
  };
  const after = (a: { text: string }, edit: ReturnType<typeof setLink>) => {
    if (typeof edit === 'string') throw new Error(edit);
    return a.text.slice(0, edit.from) + edit.insert + a.text.slice(edit.to);
  };

  it('reads two neighbouring parts counted under one name, however it is spaced, as one link', () => {
    const a = at(`[**Bo|ok**](${SHOP} "count=Book  now")[*now*](${SHOP} "count=Book now")`);
    expect((linkAt(a, s.pages) as { tokens: unknown[] }).tokens).toHaveLength(2);
  });

  it('keeps two neighbouring links to one address counted under different names apart', () => {
    const a = at(`[**Bo|ok**](${SHOP} "count=Book")[*now*](${SHOP} "count")`);
    expect((linkAt(a, s.pages) as { tokens: unknown[] }).tokens).toHaveLength(1);
    // Re-pointed without saying, a link keeps its count; its neighbour is left alone.
    expect(after(a, setLink(a, s.pages, typedLink('shop.example/b', s.pages)!))).toBe(
      `[**Book**](${SHOP}b "count=Book")[*now*](${SHOP} "count")`
    );
  });

  it('writes the count it is given, and takes it off when given none', () => {
    const a = at(`See [th|e shop](${SHOP} "rel=sponsored") now`);
    expect(after(a, setLink(a, s.pages, typedLink(SHOP, s.pages)!, undefined, undefined, { event: 'Shop' }))).toBe(
      `See [the shop](${SHOP} "rel=sponsored count=Shop") now`
    );
    expect(after(a, setLink(a, s.pages, typedLink(SHOP, s.pages)!, undefined, undefined, {}))).toBe(
      `See [the shop](${SHOP} "rel=sponsored count") now`
    );
    const counted = at(`See [th|e shop](${SHOP} "count=Shop") now`);
    expect(after(counted, setLink(counted, s.pages, typedLink(SHOP, s.pages)!, undefined, undefined, null))).toBe(
      `See [the shop](${SHOP}) now`
    );
    // A page has none to keep.
    expect(after(counted, setLink(counted, s.pages, typedLink('/about/', s.pages)!))).toBe('See [the shop](/about/) now');
    // New words linked to a web address take it.
    const words = { text: 'See the shop now', start: 4, end: 12 };
    expect(after(words, setLink(words, s.pages, typedLink(SHOP, s.pages)!, undefined, undefined, {}))).toBe(
      `See [the shop](${SHOP} "count") now`
    );
  });
});

describe('a count read back from a page', () => {
  const s = fresh();

  it('comes from the copy the canvas sends, which may carry the anchor’s name', () => {
    expect(richDom([{ tag: 'p', children: [{ tag: 'a', href: SHOP, event: 'Shop', children: ['x'] }] }])).not.toBeNull();
    expect(richDom([{ tag: 'a', href: SHOP, event: 5, children: ['x'] }])).toBeNull();
    expect(richDom([{ tag: 'a', href: SHOP, event: 'x'.repeat(201), children: ['x'] }])).toBeNull();
    const { blocks } = blocksFromDom(
      [
        {
          tag: 'p',
          children: [
            { tag: 'a', href: SHOP, event: '', children: ['x'] },
            ' ',
            { tag: 'a', href: SHOP, event: ' Shop  visit ', children: ['y'] },
            ' ',
            { tag: 'a', href: '/about/', event: 'About', children: ['z'] }
          ]
        }
      ],
      s.pages
    );
    expect(blocks).toEqual([
      {
        type: 'p',
        spans: [
          { text: 'x', link: { type: 'url', target: SHOP, count: {} } },
          { text: ' ' },
          { text: 'y', link: { type: 'url', target: SHOP, count: { event: 'Shop visit' } } },
          { text: ' ' },
          { text: 'z', link: { type: 'page', target: aboutOf(s).id } }
        ]
      }
    ]);
  });

  it('comes from the Posts writer’s anchor, which the link dialog changes, never from the link it kept for the anchor', () => {
    const kept = (l: LinkValue) => `so-link:${JSON.stringify(l)}`;
    const links = articleLinks(s);
    const read = (node: object) =>
      blocksFromDom([{ tag: 'p', children: [{ tag: 'a', children: ['deal'], ...node }] }], s.pages, links).blocks;
    expect(read({ href: kept({ type: 'url', target: SHOP, count: { event: 'Old' } }) })).toEqual([
      { type: 'p', spans: [{ text: 'deal', link: { type: 'url', target: SHOP } }] }
    ]);
    expect(read({ href: kept({ type: 'url', target: SHOP }), event: 'New' })).toEqual([
      { type: 'p', spans: [{ text: 'deal', link: { type: 'url', target: SHOP, count: { event: 'New' } } }] }
    ]);
    expect(read({ href: SHOP, event: '' })).toEqual([
      { type: 'p', spans: [{ text: 'deal', link: { type: 'url', target: SHOP, count: {} } }] }
    ]);
  });
});

describe('a counted link on the published site', () => {
  const s = fresh();
  const roots: string[] = [];
  afterAll(() => roots.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('resolves with the event’s name, or an empty one for its words, and nothing on a link that is not counted', () => {
    expect(resolveLink({ type: 'url', target: SHOP, count: { event: 'Shop' } }, { state: s })).toEqual({ href: SHOP, event: 'Shop' });
    expect(resolveLink({ type: 'url', target: SHOP, newTab: true, count: {} }, { state: s })).toEqual({
      href: SHOP,
      newTab: true,
      event: ''
    });
    expect(resolveLink({ type: 'url', target: SHOP }, { state: s })).toEqual({ href: SHOP });
    expect(resolveLink({ type: 'url', target: SHOP, count: { event: 'x'.repeat(60) } }, { state: s })).toEqual({ href: SHOP, event: '' });
    expect(resolveLink({ type: 'page', target: aboutOf(s).id, count: {} } as LinkValue, { state: s })).toEqual({ href: '/about/' });
  });

  /** The Home page server-rendered as the exported site renders it (see button-width-browser.test.ts). */
  async function renderHome(state: ProjectState): Promise<string> {
    mkdirSync(resolve('.tmp'), { recursive: true });
    const dir = mkdtempSync(join(resolve('.tmp'), 'link-count-'));
    roots.push(dir);
    const paths = join(dir, 'app-paths.js');
    writeFileSync(paths, 'export const resolve = (p) => p; export const asset = (p) => p; export const base = "";\n');
    const navigation = join(dir, 'app-navigation.js');
    writeFileSync(navigation, 'export const beforeNavigate = () => {}; export const afterNavigate = () => {};\n');
    for (const [path, source] of generateProject(state)) {
      if (!path.startsWith('src/') || !/\.(svelte|js)$/.test(path)) continue;
      const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
      mkdirSync(dirname(out), { recursive: true });
      const code = path.endsWith('.svelte')
        ? compile(source, { filename: path, generate: 'server', runes: true, css: 'injected' }).js.code
        : source;
      writeFileSync(
        out,
        code
          .replace(/^import (["'])[^"'\n]+\.css\1;?$/gm, '')
          .replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1')
          .replace(/(["'])\$app\/paths\1/g, JSON.stringify(paths))
          .replace(/(["'])\$app\/navigation\1/g, JSON.stringify(navigation))
      );
    }
    const Page = (await import(/* @vite-ignore */ join(dir, 'src/routes/+page.svelte.js'))).default as Component<Record<string, unknown>>;
    return render(Page, { props: {} }).body.replace(/<!--[\s\S]*?-->/g, '');
  }

  it('renders its anchor with the name, on a button and in text alike', async () => {
    let state = blank();
    const owner = { kind: 'page' as const, id: state.site.homePageId };
    let r = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]);
    const section = r.results.at(-1)!.nodeId as string;
    r = applyOperations(r.state, [{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'button', text: 'Book' }]);
    const button = r.results.at(-1)!.nodeId as string;
    r = applyOperations(r.state, [
      {
        type: 'node.setContent',
        owner,
        nodeId: button,
        field: 'link',
        value: { type: 'url', target: 'https://book.example/', newTab: true, count: { event: 'Book a call' } }
      },
      {
        type: 'node.insert',
        owner,
        parentId: section,
        slot: 'content',
        primitive: 'richtext',
        text: 'Read [the **guide**](https://guide.example/ "count") or [the menu](https://menu.example/).'
      }
    ] as EditOperation[]);
    state = r.state;
    const body = await renderHome(state);
    expect(body).toMatch(
      /<a [^>]*href="https:\/\/book\.example\/"[^>]*data-siteorigin-event="Book a call"|<a [^>]*data-siteorigin-event="Book a call"[^>]*href="https:\/\/book\.example\/"/
    );
    expect(body).toMatch(
      /<a [^>]*href="https:\/\/guide\.example\/"[^>]*data-siteorigin-event=""|<a [^>]*data-siteorigin-event=""[^>]*href="https:\/\/guide\.example\/"/
    );
    expect(body).not.toMatch(/<a [^>]*href="https:\/\/menu\.example\/"[^>]*data-siteorigin-event/);
  });

  it('is recorded by a script in every published page’s head while a service the site added records events, never in the preview', () => {
    const none = blank();
    expect([recordsEvents(none.site), linkEventsScript(none.site), eventServices(none.site)]).toEqual([false, '', []]);
    // Every anchor the site's Link (a link, a whole card, a text's linked words) and Action draw carries the name.
    expect([linkSvelte(false).match(/data-siteorigin-event=/g)?.length, ACTION_SVELTE.match(/data-siteorigin-event=/g)?.length]).toEqual([
      3, 1
    ]);
    // Cloudflare Web Analytics records no events.
    const cloudflare = run(none, {
      type: 'site.update',
      integrations: { cloudflare: { token: '0123456789abcdef0123456789abcdef' } }
    } as EditOperation);
    expect(recordsEvents(cloudflare.site)).toBe(false);
    expect(publishedHead(cloudflare)).not.toContain('so-link-events');
    // Nor does Google Ads, which records only its conversion, even with a conversion label; beside Google Analytics on
    // the Google tag they share, a click goes to Analytics' stream alone.
    const ads = run(none, {
      type: 'site.update',
      integrations: { googleAds: { conversionId: 'AW-123456789', label: 'AbC-D_efG123' } }
    } as EditOperation);
    expect([recordsEvents(ads.site), eventServices(ads.site)]).toEqual([false, []]);
    expect(publishedHead(ads)).not.toContain('so-link-events');
    const adsAndGa = run(ads, {
      type: 'site.update',
      integrations: { googleAnalytics: { measurementId: 'G-AB12CD34EF' } }
    } as EditOperation);
    expect(eventServices(adsAndGa.site)).toEqual(['Google Analytics']);
    expect(linkEventsScript(adsAndGa.site)).toContain(`send_to: 'G-AB12CD34EF'`);
    expect(linkEventsScript(adsAndGa.site)).not.toContain('AW-123456789');
    // Every other service records events.
    expect(EVENT_SERVICES).toEqual([
      'Fathom Analytics',
      'Plausible Analytics',
      'Simple Analytics',
      'Pirsch',
      'Umami',
      'Rybbit',
      'Microsoft Clarity',
      'Google Analytics',
      'PostHog',
      'Matomo',
      'Ahrefs Web Analytics',
      'DataFast',
      'Cabin Analytics',
      'OpenPanel',
      'Swetrix',
      'Vemetric',
      'Seline',
      'Clicky',
      'Betterloop'
    ]);
    const fathom = run(none, {
      type: 'site.update',
      integrations: { fathom: { siteId: 'ABCDEFGH' }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }
    } as EditOperation);
    expect(eventServices(fathom.site)).toEqual(['Fathom Analytics', 'Google Analytics']);
    expect(recordsEvents(fathom.site)).toBe(true);
    const script = linkEventsScript(fathom.site);
    expect(script).toContain('window.fathom?.trackEvent?.(name)');
    expect(script).toContain(`googleEventName(name), { send_to: 'G-AB12CD34EF', link_url: url }`);
    expect(script).toContain('const googleEventName');
    expect(script).not.toContain('data-so-consent');
    expect(publishedHead(fathom).endsWith(script)).toBe(true);
    // Without Google Analytics, its naming is left out.
    expect(
      linkEventsScript(
        run(none, { type: 'site.update', integrations: { umami: { websiteId: '6f2b8c1e-3d4a-4b5c-9e7f-0a1b2c3d4e5f' } } } as EditOperation)
          .site
      )
    ).not.toContain('googleEventName');
    // On a site that asks, it is outside the template the services wait in, and checks the visitor's choice.
    const asks = run(fathom, { type: 'site.update', privacyConsent: true } as EditOperation);
    const head = publishedHead(asks);
    expect(head.indexOf('so-link-events')).toBeGreaterThan(head.indexOf(`</template>`));
    expect(head.indexOf(`<template id="${CONSENT_TEMPLATE_IDS.analytics}">`)).toBeGreaterThan(-1);
    // Each service goes by the answer for its own purpose (#5774).
    const asked = linkEventsScript(asks.site);
    expect(asked).toContain(`if (d.documentElement.getAttribute(says) !== 'accept') continue;`);
    expect(asked).toContain(`window.fathom?.trackEvent?.(name), "data-so-consent-analytics"]`);
    expect(asked).toContain(`link_url: url }), "data-so-consent-analytics"]`);
    // The published layout carries it; the editor's preview has none of it.
    expect(generateProject(fathom).get(LAYOUT)).toContain('so-link-events');
    expect(generateProject(fathom, { instrument: true }).get(LAYOUT)).not.toContain('so-link-events');
  });

  it('is recorded through each service’s own call, and calls none that has not loaded', () => {
    const settings = { measurementId: 'G-AB12CD34EF' };
    const calls: Record<string, unknown[]> = {};
    const record =
      (id: string) =>
      (...args: unknown[]) =>
        void (calls[id] = args);
    // Each service's script as it is once loaded, reporting what it is asked to record.
    const loaded = (): Record<string, unknown> => ({
      fathom: { trackEvent: record('fathom') },
      plausible: record('plausible'),
      sa_event: record('simpleAnalytics'),
      pirsch: record('pirsch'),
      umami: { track: record('umami') },
      rybbit: { event: record('rybbit') },
      clarity: record('clarity'),
      gtag: record('googleAnalytics'),
      posthog: { capture: record('posthog') },
      // Matomo runs a function on its queue with the tracker as `this`.
      _paq: { push: ([run]: [(this: unknown) => void]) => run.call({ trackEvent: record('matomo') }) },
      AhrefsAnalytics: { sendEvent: record('ahrefs') },
      datafast: record('datafast'),
      cabin: { event: record('cabin') },
      op: (_: 'track', ...args: unknown[]) => record('openpanel')(...args),
      soSwetrix: { track: record('swetrix') },
      vmtrc: record('vemetric'),
      seline: { track: record('seline') },
      clicky: { goal: record('clicky') },
      Betterloop: { track: record('betterloop') },
      location: { host: 'away.test' },
      document
    });
    // A page of a site that does not ask: no answer on <html>.
    const document = { documentElement: { getAttribute: () => null } };
    const url = 'https://away.test/book';
    // As the page runs it, with the service's globals on the window.
    // DataFast's and Betterloop's naming as the published script holds it.
    const script = linkEventsScript(
      run(fresh(), {
        type: 'site.update',
        integrations: {
          datafast: { websiteId: 'dfid_AbC123', domain: 'riverside.test' },
          betterloop: { writeKey: 'bl_0123456789abcdefghijklmn' }
        }
      } as EditOperation).site
    );
    const naming = ['datafastGoalName', 'betterloopEventName']
      .map((helper) => new RegExp(`const ${helper} = [\\s\\S]*?\\n\\t};`).exec(script)![0])
      .join('\n');
    const send = (source: string, window: Record<string, unknown>, name = 'Book a call') =>
      // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
      new Function('window', 'googleEventName', `${naming}\nwith (window) return ${source};`)(window, (n: string) => n.replace(/ /g, '_'))(
        name,
        url
      );
    for (const i of INTEGRATIONS.filter((i) => i.event)) {
      send(i.event!(settings), loaded());
      // Nothing loaded: nothing fails (the services with a queue queue it).
      expect(() => send(i.event!(settings), { location: { host: 'away.test' }, document })).not.toThrow();
    }
    expect(calls).toEqual({
      fathom: ['Book a call'],
      plausible: ['Book a call', { props: { url } }],
      simpleAnalytics: ['Book a call', { url }],
      pirsch: ['Book a call', { meta: { url } }],
      umami: ['Book a call', { url }],
      rybbit: ['Book a call', { url }],
      clarity: ['event', 'Book a call'],
      googleAnalytics: ['event', 'Book_a_call', { send_to: 'G-AB12CD34EF', link_url: url }],
      posthog: ['Book a call', { url }],
      matomo: ['Links', 'Book a call', url],
      ahrefs: ['Book a call', { props: { url } }],
      datafast: ['book_a_call', { url }],
      cabin: ['Book a call'],
      openpanel: ['Book a call', { url }],
      swetrix: [{ ev: 'Book a call', meta: { url } }],
      vemetric: ['trackEvent', 'Book a call', { eventData: { url }, beacon: true }],
      seline: ['Book a call', { url }],
      clicky: ['Book a call'],
      betterloop: ['Book.a.call']
    });
    // DataFast's goal names are lowercase letters, digits, _, - and :, and two of them are calls of its own (#5759).
    const goal = (name: string) => {
      send(INTEGRATIONS.find((i) => i.id === 'datafast')!.event!(settings), loaded(), name);
      return (calls.datafast as unknown[])[0];
    };
    // A name Betterloop's view of named events counts: a letter, then letters, digits, _, -, . and :, at most 80, never
    // one starting with $, which it keeps for its own, and never a run its script would send as [id] (#6518).
    const named = (name: string) => {
      send(INTEGRATIONS.find((i) => i.id === 'betterloop')!.event!(settings), loaded(), name);
      return (calls.betterloop as unknown[])[0];
    };
    const names = [
      'Réserver une table !',
      '$time_on_page',
      '$10 offer',
      'v1.2:beta-x',
      'Token: sale',
      'Request a free quotation',
      'form submitted',
      'Supercalifragilisticexpialidocious',
      'Call 0123456789',
      'Call 1234567',
      '-ProductCatalog-1234567A',
      'Download 9acbaabc-1234-4321-8901-0123456789ab.pdf',
      'Book . . a call',
      'form_submitted',
      '予約',
      'word '.repeat(20)
    ].map(named);
    expect(names).toEqual([
      'Reserver.une.table',
      'time_on_page',
      'link.10.offer',
      'v1.2.beta-x',
      'Token.sale',
      'Request.a.free.quotation',
      // Apart from a sent form's form_submitted.
      'form.submitted',
      // What its script would hide as [id]: an identifier and a long number.
      'id',
      'Call.number',
      'Call.number',
      'link.-ProductCatalog-number',
      'Download.id.pdf',
      'Book.a.call',
      'link.form_submitted',
      'link_click',
      'word.'.repeat(15) + 'word'
    ]);
    // As Betterloop's script would send each: what it reads as an ID ([id]) is no name at all.
    for (const n of names as string[]) {
      expect(n, n).toMatch(/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/);
      expect(n, n).not.toMatch(/\b[a-z\d_-]{24,}\b|\b\d{7,}\b/i);
    }
    expect(['Réserver une table !', 'payment', 'Identify', '予約', `${'a'.repeat(63)} b`].map(goal)).toEqual([
      'reserver_une_table',
      'link_payment',
      'link_identify',
      'link_click',
      'a'.repeat(63)
    ]);
    // Ahrefs' script records a click on a link to another site itself (#5757): only the site's own address is sent.
    delete calls.ahrefs;
    const ahrefs = INTEGRATIONS.find((i) => i.id === 'ahrefs')!;
    send(ahrefs.event!(settings), { ...loaded(), location: { host: 'riverside.test' } });
    expect(calls.ahrefs).toBeUndefined();
  });
});
