/**
 * From a selected title or picture of a post feed to the entry it shows (#6428). A code component's part stands for
 * the same part of every card, so the Inspector and the canvas menu name the entries the section lists, as its
 * filters, order, pin and limit leave them, each a way to it in Content; one entry alone is offered by name. The
 * section's own heading shows none.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { EditOperation } from '@shared/ops';
import type { ElementRef, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { codePartListFields, codePartShowsList } from '@shared/code-text';
import { entryAt, feedAt, jumpSection, returnTarget, shownEntryAt, shownEntryField } from '../../src/renderer/src/lib/entry-source';
import { addEntryList } from './fixtures/entry-list-design';

// The style controls read the device's color scheme, which a render without a browser has none of.
vi.mock('../../src/renderer/src/panels/StyleControls', () => ({ StyleControls: () => null }));

type Item = { label?: string; heading?: string; description?: string; onSelect?: () => void };
const load = (path: string) => import(/* @vite-ignore */ path);
let store: {
  getState(): Record<string, unknown>;
  setState(patch: Record<string, unknown>): void;
  StoreViewContext: import('react').Context<unknown>;
  useStore: { subscribe: (listener: () => void) => () => void };
};
let codePart: { CodePartInspector: unknown };
let partPanel: { PartInspector: unknown };
let jumps: { jumpOrigin: (s: unknown, from: { section: ElementRef; item?: ElementRef }) => unknown };
let menu: {
  feedEntryItems: (s: ProjectState, ref: ElementRef, feed: unknown, followOn: (items: Item[], label: string) => void) => Item[];
};

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
  vi.stubGlobal('window', {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    builder: { platform: 'test', project: { saveLocalState: async () => undefined } }
  });
  store = await load('../../src/renderer/src/store');
  codePart = await load('../../src/renderer/src/panels/inspector/code-part');
  partPanel = await load('../../src/renderer/src/panels/inspector/part');
  jumps = await load('../../src/renderer/src/lib/collection-jumps');
  menu = await load('../../src/renderer/src/panels/canvas/feed-entry-items');
});

const run = (s: ProjectState, ...ops: unknown[]) => applyOperations(s, ops as EditOperation[]);

/** Four published projects, newest first: Reed, Kiln, Oak, Clay; and a draft. Oak and Kiln are tagged "craft". */
function site() {
  let s = createStarterState('business', 'Mullion', false);
  const entry = (entryId: string, title: string, publishedAt: string, draft = false) => ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title,
    publishedAt,
    draft
  });
  s = run(
    s,
    ...(s.collections.posts ? [] : [{ type: 'collection.create', collectionId: 'posts' }]),
    entry('en_clay', 'Clay house', '2098-01-01'),
    entry('en_oak', 'Oak table', '2098-02-01'),
    entry('en_kiln', 'Hand-Thrown', '2098-03-01'),
    entry('en_reed', 'Reed roof', '2098-04-01'),
    entry('en_plan', 'Secret plan', '2098-05-01', true)
  ).state;
  s.collections.posts.settings.taxonomies.tags.terms.craft = { label: 'Craft' };
  for (const id of ['en_oak', 'en_kiln']) s.collections.posts.entries[id].terms = { tags: ['craft'] };
  return s;
}

function placed(componentId: 'blog.posts' | 'blog.featured', props: Record<string, unknown> = {}) {
  const base = site();
  const owner: OwnerRef = { kind: 'page', id: base.site.homePageId };
  const r = run(base, { type: 'node.insert', owner, parentId: null, componentId, props });
  const nodeId = r.results[0].nodeId as string;
  const node = r.state.pages[owner.id].nodes[nodeId] as InstanceNode;
  const { parts } = r.state.components[node.definitionId];
  const part = (partId: string): ElementRef & { partId: string } => ({
    owner,
    instancePath: [nodeId],
    nodeId: parts[partId].nodeId,
    partId
  });
  return { s: r.state, owner, nodeId, part };
}

const titles = (s: ProjectState, ref: ElementRef, sample: string | null = null) =>
  feedAt(s, ref, sample)?.entries.map((e) => e.entry.title);

function render(element: ReactElement, state: ProjectState) {
  store.setState({ snapshot: { state, workspaceKey: '/Sites/mullion#1', revision: 1 }, templateMode: null, definitionMode: null });
  return renderToStaticMarkup(
    createElement(
      store.StoreViewContext.Provider,
      { value: { getState: store.getState, getInitialState: store.getState, subscribe: store.useStore.subscribe } },
      element
    )
  );
}

describe('the entries a selected part of a post feed shows', () => {
  it('are the ones the section lists, for a title, a picture and a card, and none for its heading', () => {
    const { s, part } = placed('blog.posts', { count: 3 });
    for (const id of ['cardTitle', 'cardImage', 'card', 'cardReadMore', 'list'])
      expect(titles(s, part(id)), id).toEqual(['Reed roof', 'Hand-Thrown', 'Oak table']);
    expect(feedAt(s, part('heading'))).toBeNull();
    // It names no one entry: the part is the same in every card.
    expect(feedAt(s, part('cardTitle'))!.one).toBeUndefined();
    expect(entryAt(s, part('cardTitle'))).toBeNull();
  });

  it('follow its filter, the collection’s own order, its limit and a pin', () => {
    const tagged = placed('blog.posts', { tag: 'craft', count: 4 });
    expect(titles(tagged.s, tagged.part('cardTitle'))).toEqual(['Hand-Thrown', 'Oak table']);
    const ordered = placed('blog.posts', { count: 2 });
    ordered.s.collections.posts.settings.entryOrder = ['en_clay', 'en_oak', 'en_kiln', 'en_reed'];
    expect(titles(structuredClone(ordered.s), ordered.part('cardTitle'))).toEqual(['Clay house', 'Oak table']);
    const pinned = placed('blog.featured', { entry: 'en_oak' });
    expect(feedAt(pinned.s, pinned.part('cardImage'))!.one?.entry.title).toBe('Oak table');
  });

  it('are the ones a connection finds, in place of the list’s own feed', () => {
    const { s, part, owner, nodeId } = placed('blog.posts', { count: 2 });
    (s.pages[owner.id].nodes[nodeId] as InstanceNode).listSources = {
      items: { query: { collectionId: 'posts', sort: [{ field: 'title' }], limit: 3 }, fields: { title: 'title' } }
    } as never;
    expect(titles(s, part('cardTitle'))).toEqual(['Clay house', 'Hand-Thrown', 'Oak table']);
  });

  it('are told in a layout only for the entry it is shown on, which the list leaves out', () => {
    const { s, part, nodeId, owner } = placed('blog.posts', { count: 2 });
    const layout: OwnerRef = { kind: 'template', id: 'posts' };
    const tree = s.collections.posts.settings.template!;
    tree.nodes[nodeId] = s.pages[owner.id].nodes[nodeId];
    tree.rootIds.push(nodeId);
    const ref = { ...part('cardTitle'), owner: layout };
    expect(feedAt(s, ref)).toBeNull();
    expect(titles(s, ref, 'en_reed')).toEqual(['Hand-Thrown', 'Oak table']);
  });

  it('are one entry for a card of a design’s list', () => {
    const base = site();
    const definitionId = addEntryList(base);
    const owner: OwnerRef = { kind: 'page', id: base.site.homePageId };
    const r = run(base, { type: 'node.insert', owner, definitionId });
    const ref: ElementRef = { owner, instancePath: [r.results[0].nodeId as string], nodeId: 'card-title', itemPath: ['en_kiln'] };
    expect(shownEntryAt(r.state, ref)?.entry.title).toBe('Hand-Thrown');
    const html = render(createElement(partPanel.PartInspector as never, { state: r.state, selection: ref, tokens: [] }), r.state);
    expect(html).toContain('Edit Hand-Thrown');
    expect(html.match(/Edit Hand-Thrown/g)).toHaveLength(1);
  });
});

describe('the ways to them', () => {
  it('name each entry in the Inspector, and say a style reaches them all', () => {
    const { s, part } = placed('blog.posts', { count: 2 });
    const inspector = (id: string) =>
      render(createElement(codePart.CodePartInspector as never, { state: s, selection: part(id), tokens: [] }), s);
    const html = inspector('cardTitle');
    const rows = [...html.matchAll(/class="computed-row-title"[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(rows).toEqual(['Reed roof', 'Hand-Thrown']);
    expect(html).toContain(`This section shows entries from ${s.collections.posts.settings.name}.`);
    expect(html).toContain('A style set here is shared by every entry that shows this part.');
    expect(inspector('heading')).not.toContain('computed-row');
  });

  it('name one entry alone by its title, and open it', async () => {
    const { s, part } = placed('blog.featured');
    const html = render(createElement(codePart.CodePartInspector as never, { state: s, selection: part('cardTitle'), tokens: [] }), s);
    expect(html).toContain('Edit Reed roof’s title');
    const items = menu.feedEntryItems(s, part('cardTitle'), feedAt(s, part('cardTitle')), () => undefined);
    expect(items.map((i) => i.label)).toEqual(['Edit Reed roof’s title']);
    vi.stubGlobal('document', { querySelector: () => null, getElementById: () => null });
    vi.stubGlobal('requestAnimationFrame', () => 0);
    store.setState({ pageId: s.site.homePageId, leftTab: 'layers', mode: 'edit', post: null });
    items[0].onSelect!();
    await vi.waitFor(() => expect(store.getState().post).toMatchObject({ entryId: 'en_reed' }));
    expect(store.getState().contentReturn).toMatchObject({ section: part('cardTitle'), item: { entryId: 'en_reed' } });
    vi.stubGlobal('document', undefined);
    vi.stubGlobal('requestAnimationFrame', undefined);
  });

  it('list the entries from the canvas menu', async () => {
    const { s, part } = placed('blog.posts', { count: 2 });
    const ref = part('cardImage');
    const opened = new Promise<Item[]>((done) => {
      const [item, ...rest] = menu.feedEntryItems(s, ref, feedAt(s, ref), done);
      expect(rest).toEqual([]);
      expect(item.label).toBe(`Edit an entry in ${s.collections.posts.settings.name}…`);
      item.onSelect!();
    });
    expect((await opened).map((i) => i.heading ?? i.label)).toEqual([
      `Shown from ${s.collections.posts.settings.name}`,
      'Reed roof',
      'Hand-Thrown'
    ]);
  });

  it('come back to the part, or to the one card while it shows the same entry', () => {
    const { s, part, owner, nodeId } = placed('blog.featured');
    const view = { kind: 'page' as const, pageId: owner.id };
    const section: ElementRef = { owner, instancePath: [], nodeId };
    const ref = part('cardTitle');
    expect(returnTarget(s, { opening: '', view, section: ref })).toEqual(ref);
    expect(returnTarget(s, { opening: '', view, section, item: { ref, entryId: 'en_reed' } })).toEqual(ref);
    expect(returnTarget(s, { opening: '', view, section, item: { ref, entryId: 'en_oak' } })).toEqual(section);
    // Another post taking the lead leaves the title selected, not the whole section; a picked card's section stands in.
    expect(jumpSection(s, ref)).toEqual(ref);
    expect(jumpSection(s, { ...ref, itemPath: ['en_reed'] })).toEqual(section);
    store.setState({ snapshot: { state: s, workspaceKey: 'w', revision: 1 }, pageId: owner.id, templateMode: null, leftTab: 'layers' });
    expect(jumps.jumpOrigin(store.getState(), { section: ref, item: ref })).toMatchObject({ item: { ref, entryId: 'en_reed' } });
  });
});

describe('the one field a selected part shows (#6933)', () => {
  const field = (s: ProjectState, ref: ElementRef) => shownEntryField(s, ref)?.field ?? null;

  it('is the picture, the excerpt or the title a feed’s part shows, and none for a card or what the writer has no control for', () => {
    const { s, part } = placed('blog.featured');
    const parts = ['cardImage', 'cardText', 'cardTitle', 'card', 'cardMeta', 'cardCategory', 'heading', 'root'];
    expect(parts.map((id) => field(s, part(id)))).toEqual(['featuredImage', 'excerpt', 'title', null, null, null, null, null]);
    expect(shownEntryField(s, part('cardImage'))?.at.entry.id).toBe('en_reed');
    // A part that stands for the same part of several entries opens none of them at a field.
    const many = placed('blog.posts', { count: 3 });
    expect(field(many.s, many.part('cardImage'))).toBeNull();
  });

  it('says where Edit goes, and opens the writer at the picture with Back to the part', async () => {
    const { s, part } = placed('blog.featured');
    const ref = part('cardImage');
    const html = render(createElement(codePart.CodePartInspector as never, { state: s, selection: ref, tokens: [] }), s);
    expect(html).toContain('Edit Reed roof’s featured image');
    expect(html).not.toContain('Edit Reed roof<');
    const items = menu.feedEntryItems(s, ref, feedAt(s, ref), () => undefined);
    expect(items.map((i) => i.label)).toEqual(['Edit Reed roof’s featured image']);
    expect(menu.feedEntryItems(s, part('card'), feedAt(s, part('card')), () => undefined).map((i) => i.label)).toEqual(['Edit Reed roof']);
    // The writer's details are closed: the group holding the picture opens, then its Change is focused.
    const change = { focus: vi.fn(), scrollIntoView: vi.fn(), closest: () => body, contains: () => true, isConnected: true };
    const body = { id: 'details-body' };
    const decoy = { focus: vi.fn(), scrollIntoView: vi.fn(), closest: () => body, contains: () => true, isConnected: true };
    const head = { click: vi.fn() };
    const asked: string[] = [];
    vi.stubGlobal('document', {
      querySelector: (sel: string) => {
        asked.push(sel);
        // Its Change, never another button the field shows (Fix in Assets).
        if (sel.includes('[data-entry-field="featuredImage"] .insp-image-acts button')) return change;
        if (sel.includes('[data-entry-field="featuredImage"]') && sel.includes('button')) return decoy;
        return sel.includes('aria-controls="details-body"') ? head : null;
      },
      getElementById: () => null
    });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('CSS', { escape: (v: string) => v });
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => (setTimeout(f, 0), 0));
    store.setState({ pageId: s.site.homePageId, leftTab: 'layers', mode: 'edit', post: null });
    items[0].onSelect!();
    await vi.waitFor(() => expect(change.focus).toHaveBeenCalled());
    expect(store.getState().post).toMatchObject({ entryId: 'en_reed' });
    expect(store.getState().contentReturn).toMatchObject({ section: ref, item: { ref, entryId: 'en_reed' } });
    expect(head.click).toHaveBeenCalled();
    expect(change.scrollIntoView).toHaveBeenCalled();
    expect(decoy.focus).not.toHaveBeenCalled();
    // A later choice in Content (Back, another entry, this one again from its list) leaves a reveal still waiting.
    change.focus.mockClear();
    const reach: { revealEntryField(c: string, e: string, f: string): void } = await load('../../src/renderer/src/lib/open-destination');
    const actions: { noteContentChoice(): void } = await load('../../src/renderer/src/lib/actions');
    reach.revealEntryField('posts', 'en_reed', 'featuredImage');
    actions.noteContentChoice();
    await new Promise((done) => setTimeout(done, 20));
    expect(change.focus).not.toHaveBeenCalled();
    expect(asked.some((sel) => sel.startsWith('.post-inspector:not([hidden])'))).toBe(true);
    for (const name of ['document', 'matchMedia', 'CSS', 'requestAnimationFrame']) vi.stubGlobal(name, undefined);
  });

  it('follows a connection’s map to a custom field, and a record’s picture to the field it comes from', () => {
    const { s, part, owner, nodeId } = placed('blog.featured');
    s.collections.posts.settings.fields = { photo: { type: 'image', label: 'Photo' }, blurb: { type: 'string', label: 'Blurb' } } as never;
    (s.pages[owner.id].nodes[nodeId] as InstanceNode).listSources = {
      items: {
        query: { collectionId: 'posts', limit: 1 },
        fields: { image: 'field.photo', excerpt: 'field.blurb', title: 'title', pageLink: 'entryLink' }
      }
    } as never;
    expect(['cardImage', 'cardText', 'cardTitle'].map((id) => field(s, part(id)))).toEqual(['field.photo', 'field.blurb', 'title']);
    const html = render(createElement(codePart.CodePartInspector as never, { state: s, selection: part('cardImage'), tokens: [] }), s);
    expect(html).toMatch(/Edit [^<]+’s photo/);

    const records = placed('blog.featured');
    const posts = records.s.collections.posts;
    const asset = 'as_portrait';
    records.s.assets.assets[asset] = { id: asset, kind: 'image', name: 'portrait.jpg', path: 'portrait.jpg', alt: 'A portrait' } as never;
    posts.settings.kind = 'structured';
    posts.settings.fields = { portrait: { type: 'image', label: 'Portrait' }, cover: { type: 'image', label: 'Cover' } } as never;
    // The one shown has only a cover; every other entry has a portrait, which comes first.
    for (const e of Object.values(posts.entries)) {
      delete e.featuredImage;
      e.values = { ...e.values, [e.id === 'en_reed' ? 'cover' : 'portrait']: { assetId: asset, alt: '' } } as never;
    }
    expect(shownEntryField(records.s, records.part('cardImage'))).toMatchObject({ at: { entry: { id: 'en_reed' } }, field: 'field.cover' });
  });

  it('is none for a whole card whose fields a connection leaves out but its title', () => {
    const { s, part, owner, nodeId } = placed('blog.featured');
    (s.pages[owner.id].nodes[nodeId] as InstanceNode).listSources = {
      items: { query: { collectionId: 'posts', limit: 1 }, fields: { title: 'title' } }
    } as never;
    expect(['cardTitle', 'cardText', 'card'].map((id) => field(s, part(id)))).toEqual(['title', null, null]);
    // Every word of the card from the entry's title is still the whole card.
    const fields = Object.fromEntries(['title', 'excerpt', 'category', 'dateLabel', 'byline', 'date'].map((f) => [f, 'title']));
    (s.pages[owner.id].nodes[nodeId] as InstanceNode).listSources = {
      items: { query: { collectionId: 'posts', limit: 1 }, fields: { ...fields, image: 'title', pageLink: 'entryLink' } }
    } as never;
    expect(field(s, part('card'))).toBeNull();
    // A title linked to a link of the entry's own is two of its fields.
    s.collections.posts.settings.fields = { booking: { type: 'link', label: 'Booking' } } as never;
    (s.pages[owner.id].nodes[nodeId] as InstanceNode).listSources = {
      items: { query: { collectionId: 'posts', limit: 1 }, fields: { title: 'title', pageLink: 'field.booking' } }
    } as never;
    expect(field(s, part('cardTitle'))).toBeNull();
  });

  it('focuses a custom picture’s Change, not its alt text', async () => {
    const { s } = placed('blog.featured');
    s.collections.posts.settings.fields = { photo: { type: 'image', label: 'Photo' } } as never;
    const change = { focus: vi.fn(), scrollIntoView: vi.fn(), closest: () => null, contains: () => true, isConnected: true };
    const alt = { ...change, focus: vi.fn() };
    vi.stubGlobal('document', {
      querySelector: (sel: string) =>
        sel.includes('[data-entry-value="photo"] .insp-image-acts button')
          ? change
          : sel.includes('[data-entry-value="photo"]')
            ? alt
            : null,
      getElementById: () => null
    });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('CSS', { escape: (v: string) => v });
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => (setTimeout(f, 0), 0));
    store.setState({ snapshot: { state: s, workspaceKey: 'w', revision: 1 }, post: { collectionId: 'posts', entryId: 'en_reed' } });
    const reach: { revealEntryField(c: string, e: string, f: string): void } = await load('../../src/renderer/src/lib/open-destination');
    reach.revealEntryField('posts', 'en_reed', 'field.photo');
    await vi.waitFor(() => expect(change.focus).toHaveBeenCalled());
    expect(alt.focus).not.toHaveBeenCalled();
    for (const name of ['document', 'matchMedia', 'CSS', 'requestAnimationFrame']) vi.stubGlobal(name, undefined);
  });

  it('is the field a design’s element binds, and none for one that shows no words of the entry', () => {
    const base = site();
    const definitionId = addEntryList(base);
    const owner: OwnerRef = { kind: 'page', id: base.site.homePageId };
    const r = run(base, { type: 'node.insert', owner, definitionId });
    const at = (nodeId: string): ElementRef => ({ owner, instancePath: [r.results[0].nodeId as string], nodeId, itemPath: ['en_kiln'] });
    expect(['card-title', 'card-text', 'card-date', 'card'].map((id) => field(r.state, at(id)))).toEqual(['title', 'excerpt', null, null]);
    const html = render(
      createElement(partPanel.PartInspector as never, { state: r.state, selection: at('card-text'), tokens: [] }),
      r.state
    );
    expect(html).toContain('Edit Hand-Thrown’s excerpt');
    // A button whose link is a link of the entry's own shows two of its fields.
    const placedList = r.state.pages[owner.id].nodes[r.results[0].nodeId as string] as InstanceNode;
    r.state.collections.posts.settings.fields = { booking: { type: 'link', label: 'Booking' } } as never;
    placedList.listSources = {
      items: { query: { collectionId: 'posts' }, fields: { title: 'title', pageLink: 'field.booking' } }
    } as never;
    expect(field(r.state, at('card-title'))).toBeNull();
    placedList.listSources = { items: { query: { collectionId: 'posts' }, fields: { title: 'title', pageLink: 'entryLink' } } } as never;
    expect(field(r.state, at('card-title'))).toBe('title');
    // One going to a fixed address handed down is still its words alone.
    const def = r.state.components[placedList.definitionId];
    (def.tree!.nodes['card-title'] as { link: unknown }).link = { $prop: 'more' };
    def.properties.more = { type: 'link', label: 'More', default: { type: 'url', target: 'https://example.com' } } as never;
    expect(field(r.state, at('card-title'))).toBe('title');
    // Handed down from the item around the placement, outside the design's own repeat, it is another entry's.
    placedList.props = { ...placedList.props, more: { $item: 'pageLink' } } as never;
    expect(field(r.state, at('card-title'))).toBeNull();
  });

  it('reads the fields a code part shows itself, and none it can’t tell', () => {
    const source = `<script>let { items = [], so_o } = $props();</script>
{#snippet words(row)}<span>{row.title}</span>{/snippet}
{#each items as item (item.id)}<article class={so_o?.card}><SoImage image={item.image} class={so_o?.picture} />
<SoLink link={item.pageLink} class={so_o?.title}>{item.title}</SoLink><p class={so_o?.text}>{item["excerpt"]}</p>
{@const summary = item.excerpt}<p class={so_o?.both}>{item.title} {summary}</p><span class={so_o?.marked}>{so_text?.('items.title', item.id)}{item.title}</span>
<b class={so_o?.keyed}>{so_text?.("items.title", item["id"])}{item.title}</b><i class={so_o?.made}>{\`\${item.title} \${summary}\`}</i>
<div class={so_o?.handed}>{@render words(item)}</div><span class={so_o?.more}>Read more</span></article>{/each}
<h2 class={so_o?.heading}>News</h2>`;
    const read = (part: string) => codePartListFields(source, part, 'items', ['pageLink', 'title', 'image', 'excerpt']);
    expect(read('picture')).toEqual(['image']);
    expect(read('title')?.sort()).toEqual(['pageLink', 'title']);
    expect(read('text')).toEqual(['excerpt']);
    expect(read('more')).toEqual([]);
    expect(read('handed')).toBeNull();
    expect(read('card')).toBeNull();
    // A value made of an item says nothing of which field it shows; a marked text's words and an item's ID are no field.
    expect(read('both')).toBeNull();
    expect(read('marked')).toEqual(['title']);
    expect(read('keyed')).toEqual(['title']);
    expect(read('made')).toBeNull();
    expect(read('heading')).toBeNull();
  });
});

describe('reading which parts of a code component show a list', () => {
  const shows = (source: string, part: string) => codePartShowsList(source, part, 'items', ['title', 'image', 'pageLink']);

  it('follows the items through the script, snippets and a lead story', () => {
    const source = `<script>
  // The reader's newest first; it's filled by the editor.
  let { items = [], link, so_o } = $props();
  const entries = $derived.by(() => { const usable = items.filter((i) => i.title); return usable; });
  const leadStory = $derived(entries.length > 1 ? entries[0] : undefined);
  const groups = $derived([...new Set(entries.map((i) => i.title[0]))].map((key) => ({ key, label: key })));
</script>
{#snippet words(item)}<h3 class={so_o?.title}>{item.title}</h3><span class={so_o?.more}>Read more</span>{/snippet}
{#snippet featured(item)}<div class={so_o?.lead}>{@render words(item)}</div>{/snippet}
{#snippet list()}<ul>{#each entries as entry (entry.title)}<li class={so_o?.card}>{@render words(entry)}</li>{/each}</ul>{/snippet}
<section><h2 class={so_o?.heading}>{heading}</h2>
<div class={so_o?.filter}>{#each groups as option (option.key)}<button class={so_o?.button}>{option.label}</button>{/each}</div>
{@render featured(leadStory)}<div class={so_o?.column}>{@render list()}</div>
<a class={so_o?.link} href={link.title}>All</a></section>`;
    for (const part of ['title', 'more', 'lead', 'card', 'column']) expect(shows(source, part), part).toBe(true);
    for (const part of ['heading', 'filter', 'button', 'link', 'missing']) expect(shows(source, part), part).toBe(false);
  });

  it('tells two lists apart when both call an item the same', () => {
    const source = `<script>let { items = [], people = [], so_o } = $props();</script>
{#each people as item (item.id)}<p class={so_o?.person}>{item.title}</p>{/each}
{#each items as { title, image }, i}<p class={so_o?.story}>{title}</p>{/each}`;
    expect(shows(source, 'person')).toBe(false);
    expect(shows(source, 'story')).toBe(true);
    // A snippet both lists draw their cards with shows posts only where it is handed one.
    const shared = `<script>let { items = [], people = [], so_o } = $props();</script>
{#snippet card(row)}<h3>{row.title}</h3>{/snippet}
<div class={so_o?.posts}>{#each items as post (post.id)}{@render card(post)}{/each}</div>
<div class={so_o?.team}>{#each people as person (person.id)}{@render card(person)}{/each}</div>`;
    expect([shows(shared, 'posts'), shows(shared, 'team')]).toEqual([true, false]);
    // So does one that loops over the list it is handed; one that takes the first post itself shows it wherever it is drawn.
    const lists = `<script>let { items = [], people = [], so_o } = $props();</script>
{#snippet cards(rows)}<h2 class={so_o?.label}>Latest</h2>{#each rows as row (row.id)}<h3>{row.title}</h3>{/each}{/snippet}
{#snippet lead()}{@const first = items[0]}<h3>{first.title}</h3>{/snippet}
<div class={so_o?.posts}>{@render cards(items)}</div><div class={so_o?.team}>{@render cards(people)}</div>
<div class={so_o?.lead}>{@render lead()}</div>
<div class={so_o?.staff}>{#each people as person (person.id)}{@const { title } = person}{title}{/each}</div>`;
    expect(['posts', 'team', 'lead', 'staff', 'label'].map((part) => shows(lists, part))).toEqual([true, false, true, false, false]);
  });

  it('reads no item in plain text, nor in labels made from the items', () => {
    const source = `<script>let { items = [], so_o } = $props();
const groups = $derived([...new Set(items.map((i) => i.category))].map((title) => ({ id: title, title })));</script>
<h2 class={so_o?.heading} title="The items.title field">News</h2>
{#each groups as group (group.title)}<button class={so_o?.filter}>{group.title}</button>{/each}`;
    expect([shows(source, 'heading'), shows(source, 'filter')]).toEqual([false, false]);
  });

  it('reads an item by a quoted field, taken apart, and through a typed value', () => {
    const list = (body: string) =>
      `<script lang="ts">let { items = [], so_o } = $props();\nconst posts: Array<\nRow\n> = $derived(items);</script>{#each posts as post (post.id)}<p class={so_o?.title}>${body}</p>{/each}`;
    const script = (made: string) =>
      `<script>let { items = [], so_o } = $props();\nlet banner: Row | undefined\n${made}</script><h2 class={so_o?.banner}>{banner?.title}</h2>{#each cards as card (card.id)}<p class={so_o?.title}>{card.title}</p>{/each}`;
    const picked = script('const cards = $derived(items.map(({ id, title }) => ({ id, title })))');
    expect([shows(picked, 'title'), shows(picked, 'banner')]).toEqual([true, false]);
    for (const body of ["{post['title']}", '{@const { title } = post}{title}', '{post.title}'])
      expect(shows(list(body), 'title'), body).toBe(true);
  });
});
