/**
 * Counting clicks on a chosen link (#3614): a web address or a document link marked `count` (with an event name, or
 * none for the link's own words) is stored as such through every edit that carries links, written in the text form
 * after its destination, read back from the page's anchors, and rendered with `data-click-event` on the published site,
 * whose head holds the script that records the click (generator/link-events.ts, its browser test beside this one).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import { afterAll, describe, expect, it } from 'vitest';
import type { AssetRecord, LinkValue, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { countable, linkCount, linkEventProblem, withCount, LINK_EVENT_MAX } from '@shared/link-count';
import { linkTitle } from '@shared/link-rel';
import { linkFromTarget, linkTokens, richTextToMarkdown } from '@shared/richtext';
import { blocksFromDom } from '@shared/richtext-tree';
import { EVENT_SERVICES, eventServices } from '@shared/integrations';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { normalizeLink, normalizeRichText } from '@engine/values';
import { generateProject, publishedHead, resolveLink } from '@generator/index';
import { linkEventsScript, recordsEvents } from '@generator/link-events';
import { CONSENT_TEMPLATE_ID } from '@generator/privacy-consent';
import { linkAt, setLink, typedLink } from '../../src/renderer/src/lib/richtext-commands';
import { richDom } from '../../src/renderer/src/lib/richtext';
import { articleLinks } from '../../src/renderer/src/lib/article-links';

const fresh = () => createStarterState('business', 'Test Studio', false);
const blank = () => createStarterState('blank', 'Riverside Studio', false);
const aboutOf = (s: ProjectState) => Object.values(s.pages).find((p) => p.title === 'About')!;
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const SHOP = 'https://shop.example/';
const PDF: AssetRecord = { id: 'a_menu', name: 'Menu', file: 'static/assets/menu-1a2b3c4d.pdf', mime: 'application/pdf', bytes: 10, hash: 'h3', kind: 'document', createdAt: '2026-01-01T00:00:00.000Z' };
const LAYOUT = 'src/routes/+layout.svelte';

describe('a link’s count as an edit sends it', () => {
  const s = fresh();

  it('is kept on a web address and a document, with its name as one line, or none for the link’s words', () => {
    expect(normalizeLink({ type: 'url', target: SHOP, count: {} }, s, 'Link')).toEqual({ type: 'url', target: SHOP, count: {} });
    expect(normalizeLink({ type: 'url', target: SHOP, newTab: true, rel: ['sponsored'], count: { event: '  Book\n a   call ' } }, s, 'Link')).toEqual({ type: 'url', target: SHOP, newTab: true, rel: ['sponsored'], count: { event: 'Book a call' } });
    expect(normalizeLink({ type: 'url', target: SHOP, count: true }, s, 'Link')).toEqual({ type: 'url', target: SHOP, count: {} });
    expect(normalizeLink({ type: 'url', target: SHOP, count: { event: '   ' } }, s, 'Link')).toEqual({ type: 'url', target: SHOP, count: {} });
    const withPdf = { ...s, assets: { ...s.assets, assets: { ...s.assets.assets, a_menu: PDF } } };
    expect(normalizeLink({ type: 'document', target: 'a_menu', count: { event: 'Menu' } }, withPdf, 'Link')).toEqual({ type: 'document', target: 'a_menu', count: { event: 'Menu' } });
    expect(resolveLink({ type: 'document', target: 'a_menu', count: {} }, { state: withPdf })).toEqual({ href: '/assets/menu-1a2b3c4d.pdf', download: expect.any(String), event: '' });
    // Left out, or off, it is not counted.
    for (const off of [undefined, null, false]) expect(normalizeLink({ type: 'url', target: SHOP, count: off }, s, 'Link'), String(off)).toEqual({ type: 'url', target: SHOP });
  });

  it('goes when the link no longer leads off the site or to a file', () => {
    const about = aboutOf(s);
    expect(normalizeLink({ type: 'page', target: about.id, count: { event: 'About' } }, s, 'Link')).toEqual({ type: 'page', target: about.id });
    expect(normalizeLink({ type: 'email', target: 'hi@example.com', count: {} }, s, 'Link')).toEqual({ type: 'email', target: 'hi@example.com' });
    expect(normalizeLink({ type: 'tel', target: '+1 555 0100', count: {} }, s, 'Link')).toEqual({ type: 'tel', target: '+1 555 0100' });
    expect(normalizeLink({ type: 'none', target: '', count: {} }, s, 'Link')).toEqual({ type: 'none', target: '' });
  });

  it('refuses a count it cannot read, and a name no report could show, saying why', () => {
    for (const count of ['yes', 1, [], { name: 'Book' }, { event: 5 }, { event: 'Book', extra: true }]) expect(() => normalizeLink({ type: 'url', target: SHOP, count }, s, 'Link'), JSON.stringify(count)).toThrow(/count is \{ event\?/);
    expect(() => normalizeLink({ type: 'url', target: SHOP, count: { event: 'x'.repeat(LINK_EVENT_MAX + 1) } }, s, 'Link')).toThrow(/at most 50 characters/);
    expect(() => normalizeLink({ type: 'url', target: SHOP, count: { event: 'Book\u0007' } }, s, 'Link')).toThrow(/control characters/);
    // Fifty is fine, however it was spaced.
    expect(normalizeLink({ type: 'url', target: SHOP, count: { event: ` ${'x'.repeat(LINK_EVENT_MAX)} ` } }, s, 'Link')).toEqual({ type: 'url', target: SHOP, count: { event: 'x'.repeat(LINK_EVENT_MAX) } });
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

  it('is applied, undone and changed like any edit of the link', () => {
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
    expect([countable('url'), countable('document'), countable('page'), countable('entry'), countable('email')]).toEqual([true, true, false, false, false]);
  });

  it('is set and taken off a link, and lets go when the link changes kind', () => {
    expect(withCount({ type: 'url', target: SHOP }, { event: ' Go ' })).toEqual({ type: 'url', target: SHOP, count: { event: 'Go' } });
    expect(withCount({ type: 'url', target: SHOP, count: { event: 'Go' } }, undefined)).toEqual({ type: 'url', target: SHOP });
    expect(withCount({ type: 'page', target: 'p' }, {})).toEqual({ type: 'page', target: 'p' });
    expect(linkEventProblem('')).toBeNull();
    expect(linkEventProblem('Book a call')).toBeNull();
  });
});

describe('a count in the text form', () => {
  const s = fresh();
  const about = aboutOf(s);
  const norm = (v: string) => normalizeRichText(v, s, 'Body');
  const p = (...spans: unknown[]) => ({ type: 'p', spans });

  it('is read after the destination, alone or after "new tab" and "rel=", with or without a name', () => {
    expect(norm(`[shop](${SHOP} "count")`)).toEqual([p({ text: 'shop', link: { type: 'url', target: SHOP, count: {} } })]);
    expect(norm(`[shop](${SHOP} "count=Book a call")`)).toEqual([p({ text: 'shop', link: { type: 'url', target: SHOP, count: { event: 'Book a call' } } })]);
    expect(norm(`[shop](${SHOP} "new tab count")`)).toEqual([p({ text: 'shop', link: { type: 'url', target: SHOP, newTab: true, count: {} } })]);
    expect(norm(`[shop](${SHOP} "rel=sponsored count=Paid")`)).toEqual([p({ text: 'shop', link: { type: 'url', target: SHOP, rel: ['sponsored'], count: { event: 'Paid' } } })]);
    expect(norm(`[shop](${SHOP} "new tab rel=ugc count=Say \\"hi\\" \\\\ bye")`)).toEqual([p({ text: 'shop', link: { type: 'url', target: SHOP, newTab: true, rel: ['ugc'], count: { event: 'Say "hi" \\ bye' } } })]);
    // A page of the site is never counted.
    expect(norm(`[about](${about.route} "count=About")`)).toEqual([p({ text: 'about', link: { type: 'page', target: about.id } })]);
  });

  it('leaves anything else written there as text, and refuses a name no report could show', () => {
    for (const v of [`[shop](${SHOP} "count=")`, `[shop](${SHOP} "count rel=ugc")`, `[shop](${SHOP} "count new tab")`, `[shop](${SHOP} "counted")`, `[shop](${SHOP} "count=a"b")`]) expect(norm(v), v).toEqual([p({ text: v })]);
    expect(() => norm(`[shop](${SHOP} "count=${'x'.repeat(LINK_EVENT_MAX + 1)}")`)).toThrow(/at most 50 characters/);
  });

  it('comes back as it was written, every option in its order', () => {
    const text = `[**Book**](${SHOP} "new tab rel=sponsored count=Book a call")[*now*](${SHOP} "new tab rel=sponsored count") and [the "menu"](https://menu.example/ "count=The \\"menu\\"")`;
    const blocks = norm(text);
    expect(blocks[0]).toMatchObject({ spans: [{ link: { count: { event: 'Book a call' } } }, { link: { count: {} } }, {}, { link: { count: { event: 'The "menu"' } } }] });
    expect(richTextToMarkdown(blocks, s.pages)).toBe(text);
    expect(normalizeRichText(richTextToMarkdown(blocks, s.pages), s, 'Body')).toEqual(blocks);
    expect(linkTitle(false, [], { event: 'a\\b' })).toBe(' "count=a\\\\b"');
  });

  it('is found in a line as the parser reads it', () => {
    const tokens = linkTokens(`a [b](${SHOP} "count") [c](${SHOP} "count=Go") [d](${SHOP} "new tab")`, (t, n, r) => linkFromTarget(t, s.pages, n, r));
    expect(tokens.map((t) => t.count)).toEqual([{}, { event: 'Go' }, undefined]);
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

  it('keeps two neighbouring links to one address counted under different names apart', () => {
    const a = at(`[**Bo|ok**](${SHOP} "count=Book")[*now*](${SHOP} "count")`);
    expect((linkAt(a, s.pages) as { tokens: unknown[] }).tokens).toHaveLength(1);
    // Re-pointed without saying, a link keeps its count; its neighbour is left alone.
    expect(after(a, setLink(a, s.pages, typedLink('shop.example/b', s.pages)!))).toBe(`[**Book**](${SHOP}b "count=Book")[*now*](${SHOP} "count")`);
  });

  it('writes the count it is given, and takes it off when given none', () => {
    const a = at(`See [th|e shop](${SHOP} "rel=sponsored") now`);
    expect(after(a, setLink(a, s.pages, typedLink(SHOP, s.pages)!, undefined, undefined, { event: 'Shop' }))).toBe(`See [the shop](${SHOP} "rel=sponsored count=Shop") now`);
    expect(after(a, setLink(a, s.pages, typedLink(SHOP, s.pages)!, undefined, undefined, {}))).toBe(`See [the shop](${SHOP} "rel=sponsored count") now`);
    const counted = at(`See [th|e shop](${SHOP} "count=Shop") now`);
    expect(after(counted, setLink(counted, s.pages, typedLink(SHOP, s.pages)!, undefined, undefined, null))).toBe(`See [the shop](${SHOP}) now`);
    // A page has none to keep.
    expect(after(counted, setLink(counted, s.pages, typedLink('/about/', s.pages)!))).toBe('See [the shop](/about/) now');
    // New words linked to a web address take it.
    const words = { text: 'See the shop now', start: 4, end: 12 };
    expect(after(words, setLink(words, s.pages, typedLink(SHOP, s.pages)!, undefined, undefined, {}))).toBe(`See [the shop](${SHOP} "count") now`);
  });
});

describe('a count read back from a page', () => {
  const s = fresh();

  it('comes from the copy the canvas sends, which may carry the anchor’s name', () => {
    expect(richDom([{ tag: 'p', children: [{ tag: 'a', href: SHOP, event: 'Shop', children: ['x'] }] }])).not.toBeNull();
    expect(richDom([{ tag: 'a', href: SHOP, event: 5, children: ['x'] }])).toBeNull();
    expect(richDom([{ tag: 'a', href: SHOP, event: 'x'.repeat(201), children: ['x'] }])).toBeNull();
    const { blocks } = blocksFromDom([{ tag: 'p', children: [{ tag: 'a', href: SHOP, event: '', children: ['x'] }, ' ', { tag: 'a', href: SHOP, event: ' Shop  visit ', children: ['y'] }, ' ', { tag: 'a', href: '/about/', event: 'About', children: ['z'] }] }], s.pages);
    expect(blocks).toEqual([{ type: 'p', spans: [{ text: 'x', link: { type: 'url', target: SHOP, count: {} } }, { text: ' ' }, { text: 'y', link: { type: 'url', target: SHOP, count: { event: 'Shop visit' } } }, { text: ' ' }, { text: 'z', link: { type: 'page', target: aboutOf(s).id } }] }]);
  });

  it('comes from the Posts writer’s anchor, which the link dialog changes, never from the link it kept for the anchor', () => {
    const kept = (l: LinkValue) => `so-link:${JSON.stringify(l)}`;
    const links = articleLinks(s);
    const read = (node: object) => blocksFromDom([{ tag: 'p', children: [{ tag: 'a', children: ['deal'], ...node }] }], s.pages, links).blocks;
    expect(read({ href: kept({ type: 'url', target: SHOP, count: { event: 'Old' } }) })).toEqual([{ type: 'p', spans: [{ text: 'deal', link: { type: 'url', target: SHOP } }] }]);
    expect(read({ href: kept({ type: 'url', target: SHOP }), event: 'New' })).toEqual([{ type: 'p', spans: [{ text: 'deal', link: { type: 'url', target: SHOP, count: { event: 'New' } } }] }]);
    expect(read({ href: SHOP, event: '' })).toEqual([{ type: 'p', spans: [{ text: 'deal', link: { type: 'url', target: SHOP, count: {} } }] }]);
  });
});

describe('a counted link on the published site', () => {
  const s = fresh();
  const roots: string[] = [];
  afterAll(() => roots.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('resolves with the event’s name, or an empty one for its words, and nothing on a link that is not counted', () => {
    expect(resolveLink({ type: 'url', target: SHOP, count: { event: 'Shop' } }, { state: s })).toEqual({ href: SHOP, event: 'Shop' });
    expect(resolveLink({ type: 'url', target: SHOP, newTab: true, count: {} }, { state: s })).toEqual({ href: SHOP, newTab: true, event: '' });
    expect(resolveLink({ type: 'url', target: SHOP }, { state: s })).toEqual({ href: SHOP });
    expect(resolveLink({ type: 'url', target: SHOP, count: { event: 'x'.repeat(60) } }, { state: s })).toEqual({ href: SHOP, event: '' });
    expect(resolveLink({ type: 'page', target: aboutOf(s).id, count: {} } as LinkValue, { state: s })).toEqual({ href: '/about/' });
  });

  /** The Home page server-rendered as the exported site renders it (see button-width.test.ts). */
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
      const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true, css: 'injected' }).js.code : source;
      writeFileSync(
        out,
        code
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
      { type: 'node.setContent', owner, nodeId: button, field: 'link', value: { type: 'url', target: 'https://book.example/', newTab: true, count: { event: 'Book a call' } } },
      { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'richtext', text: 'Read [the **guide**](https://guide.example/ "count") or [the menu](https://menu.example/).' }
    ] as EditOperation[]);
    state = r.state;
    const body = await renderHome(state);
    expect(body).toMatch(/<a [^>]*href="https:\/\/book\.example\/"[^>]*data-click-event="Book a call"|<a [^>]*data-click-event="Book a call"[^>]*href="https:\/\/book\.example\/"/);
    expect(body).toMatch(/<a [^>]*href="https:\/\/guide\.example\/"[^>]*data-click-event=""|<a [^>]*data-click-event=""[^>]*href="https:\/\/guide\.example\/"/);
    expect(body).not.toMatch(/<a [^>]*href="https:\/\/menu\.example\/"[^>]*data-click-event/);
  });

  it('is recorded by a script in every published page’s head while a service the site added records events, never in the preview', () => {
    const none = blank();
    expect([recordsEvents(none.site), linkEventsScript(none.site), eventServices(none.site)]).toEqual([false, '', []]);
    // Cloudflare Web Analytics records no events.
    const cloudflare = run(none, { type: 'site.update', integrations: { cloudflare: { token: '0123456789abcdef0123456789abcdef' } } } as EditOperation);
    expect(recordsEvents(cloudflare.site)).toBe(false);
    expect(publishedHead(cloudflare)).not.toContain('so-link-events');
    expect(EVENT_SERVICES).toEqual(['Fathom Analytics', 'Plausible Analytics', 'Umami', 'Google Analytics']);
    const fathom = run(none, { type: 'site.update', integrations: { fathom: { siteId: 'ABCDEFGH' }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } } } as EditOperation);
    expect(eventServices(fathom.site)).toEqual(['Fathom Analytics', 'Google Analytics']);
    const script = linkEventsScript(fathom.site);
    expect(script).toContain('window.fathom?.trackEvent?.(name)');
    expect(script).toContain(`googleEventName(name), { send_to: 'G-AB12CD34EF', link_url: url }`);
    expect(script).toContain('const googleEventName');
    expect(script).not.toContain('data-so-consent-choice');
    expect(publishedHead(fathom).endsWith(script)).toBe(true);
    // Without Google Analytics, its naming is left out.
    expect(linkEventsScript(run(none, { type: 'site.update', integrations: { umami: { websiteId: '6f2b8c1e-3d4a-4b5c-9e7f-0a1b2c3d4e5f' } } } as EditOperation).site)).not.toContain('googleEventName');
    // On a site that asks, it is outside the template the services wait in, and checks the visitor's choice.
    const asks = run(fathom, { type: 'site.update', privacyConsent: true } as EditOperation);
    const head = publishedHead(asks);
    expect(head.indexOf('so-link-events')).toBeGreaterThan(head.indexOf(`</template>`));
    expect(head.indexOf(`<template id="${CONSENT_TEMPLATE_ID}">`)).toBeGreaterThan(-1);
    expect(linkEventsScript(asks.site)).toContain(`getAttribute("data-so-consent-choice") !== 'accept'`);
    // The published layout carries it; the editor's preview has none of it.
    expect(generateProject(fathom).get(LAYOUT)).toContain('so-link-events');
    expect(generateProject(fathom, { instrument: true }).get(LAYOUT)).not.toContain('so-link-events');
  });
});
