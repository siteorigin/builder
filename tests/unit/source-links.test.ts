/**
 * The links between a source's articles, brought home as its collection is detached (#6187, shared/source-links.ts):
 * which come, where each then goes, which stay and are named, and that an undo takes back only what the detach did.
 */
import { describe, expect, it } from 'vitest';
import type { EntryDoc, LinkValue, ProjectState, RichText } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { syncedEntryChange } from '@engine/collections';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { linksHome } from '@shared/source-links';
import { detachLinks, detachOps } from '../../src/renderer/src/lib/sources';

const SITE = 'https://ghost.example';

interface Post {
  id: string;
  /** Its address on the source's site: a path there, or a whole address. */
  at?: string;
  body?: RichText;
  draft?: boolean;
  slug?: string;
  values?: EntryDoc['values'];
}

const to = (target: string, more: Partial<LinkValue> = {}): RichText => [
  { type: 'p', spans: [{ text: 'See this', link: { type: 'url', target, ...more } }] }
];
const heading = (id: string): RichText => [{ type: 'h2', id, spans: [{ text: 'A section' }] }];

const apply = (state: ProjectState, operations: EditOperation[]) => applyOperations(state, operations).state;

/** A project with each collection given synced from a source of its own, its posts at their addresses there. */
function synced(collections: Record<string, Post[]>, settings: Record<string, unknown> = {}): ProjectState {
  let s = createStarterState('blank', 'Detach', false);
  for (const [id, posts] of Object.entries(collections)) {
    s = apply(s, [
      { type: 'collection.create', collectionId: id, name: id, route: `/${id}/`, ...settings } as EditOperation,
      ...posts.map(
        (p) =>
          ({
            type: 'entry.create',
            collectionId: id,
            entryId: `en_story${p.id}`,
            title: `Story ${p.id}`,
            slug: p.slug ?? p.id,
            publishedAt: '2026-05-01',
            draft: p.draft ?? false,
            body: p.body ?? [],
            ...(p.values ? { values: p.values } : {})
          }) as EditOperation
      )
    ]);
    s = structuredClone(s);
    s.sources = {
      ...s.sources,
      [`src-${id}`]: { id: `src-${id}`, name: id, adapter: 'ghost', collectionId: id, config: { url: SITE } }
    } as ProjectState['sources'];
    s.collections[id].settings.sourceId = `src-${id}`;
    for (const p of posts)
      s.collections[id].entries[`en_story${p.id}`].source = {
        sourceId: `src-${id}`,
        externalId: p.id,
        syncedAt: '2026-05-02T00:00:00.000Z',
        contentHash: 'sha256:x',
        ...(p.at === undefined ? {} : { address: p.at.startsWith('/') ? SITE + p.at : p.at })
      };
  }
  return s;
}

const linkOf = (s: ProjectState, collection: string, id: string) => {
  const b = s.collections[collection].entries[`en_story${id}`].body[0] as { spans: Array<{ link?: LinkValue }> };
  return b.spans[0].link;
};
/** The link to `target` in post `a`, once a collection with it and `posts` is detached with its links brought home. */
const brought = (target: string, posts: Post[], more: Partial<Post> = {}, link: Partial<LinkValue> = {}) => {
  const s = synced({ news: [{ id: 'a', at: '/journal/a/', body: to(target, link), ...more }, ...posts] });
  return linkOf(apply(s, detachOps(s, 'news', true)), 'news', 'a');
};
const stays = (target: string) => ({ type: 'url', target });
const leftBehind = (s: ProjectState) =>
  validateState(s)
    .filter((d) => d.code === 'ENTRY_LINKS_TO_SOURCE')
    .map((d) => d.owner?.id);

describe('links to a source’s articles as its collection is detached', () => {
  const b: Post = { id: 'b', at: '/journal/b/', body: heading('plans') };

  it('go to the article’s entry, keeping the query, the place in its text and the new tab', () => {
    expect(brought(`${SITE}/journal/b/`, [b])).toEqual({ type: 'entry', target: 'en_storyb' });
    expect(brought(`${SITE}/journal/b/?ref=a&x=1%202#plans`, [b], {}, { newTab: true, rel: ['nofollow'] })).toEqual({
      type: 'entry',
      target: 'en_storyb',
      anchor: 'plans',
      query: '?ref=a&x=1%202',
      newTab: true
    });
    // However the address is written: the other scheme, no slash at its end, its letters escaped.
    expect(brought('http://GHOST.example/journal/b', [b])).toEqual({ type: 'entry', target: 'en_storyb' });
    const accented: Post = { id: 'c', at: '/journal/caf%C3%A9/' };
    expect(brought(`${SITE}/journal/café/`, [accented])).toEqual({ type: 'entry', target: 'en_storyc' });
    // The top of a page is every page's.
    expect(brought(`${SITE}/journal/b/#top`, [b])).toEqual({ type: 'entry', target: 'en_storyb' });
  });

  it('stay where they go somewhere no one entry here can stand in for', () => {
    const left = (target: string, posts: Post[], more: Partial<Post> = {}) => {
      expect(brought(target, posts, more)).toEqual(stays(target));
      const s = synced({ news: [{ id: 'a', at: '/journal/a/', body: to(target), ...more }, ...posts] });
      expect(linksHome(s, 'news').left).toEqual([{ entryId: 'en_storya', url: target }]);
      // Once detached, Project health names it.
      expect(leftBehind(apply(s, detachOps(s, 'news', true)))).toEqual(['en_storya']);
    };
    left(`${SITE}/content/files/plan.pdf`, [b]);
    left(`${SITE}/journal/b/#elsewhere`, [b]);
    left(`${SITE}/journal/B/`, [b]);
    left(`${SITE}/journal/b%2Fc/`, [{ ...b, at: '/journal/b/c/' }]);
    // Two entries at one address: which one it means is the author's to say.
    left(`${SITE}/journal/b/`, [b, { id: 'c', at: '/journal/b' }]);
    // The website leaves a draft out: a published link to one would stop it being made, one in a draft would not.
    left(`${SITE}/journal/b/`, [{ ...b, draft: true }]);
    expect(brought(`${SITE}/journal/b/`, [{ ...b, draft: true }], { draft: true })).toEqual({ type: 'entry', target: 'en_storyb' });
  });

  it('leave other sites’ alone, and a feed of links to other people’s pages', () => {
    expect(brought('https://elsewhere.example/journal/b/', [b])).toEqual(stays('https://elsewhere.example/journal/b/'));
    expect(brought('https://www.ghost.example/journal/b/', [b])).toEqual(stays('https://www.ghost.example/journal/b/'));
    // Each item of a link blog is at the page it is about: a link there is to that page, not to the item.
    const s = synced({
      news: [
        { id: 'a', at: 'https://one.example/x/', body: to('https://two.example/y/') },
        { id: 'b', at: 'https://two.example/y/' },
        { id: 'c', at: 'https://three.example/z/' }
      ]
    });
    expect(linksHome(s, 'news')).toEqual({ entries: {}, links: 0, left: [] });
    expect(leftBehind(apply(s, detachOps(s, 'news', true)))).toEqual([]);
    // Nor is a site half of its items are at its own.
    const half = synced({
      news: [
        { id: 'a', at: 'https://one.example/x/', body: to('https://one.example/y/') },
        { id: 'b', at: 'https://one.example/y/' },
        { id: 'c', at: 'https://two.example/y/' },
        { id: 'd', at: 'https://three.example/z/' }
      ]
    });
    expect(linksHome(half, 'news')).toEqual({ entries: {}, links: 0, left: [] });
  });

  it('leave another publication’s articles at that publication, though the project has them too', () => {
    const cited = 'https://other.example/story/';
    const s = synced({
      news: [{ id: 'a', at: '/journal/a/', body: to(cited) }],
      info: [{ id: 'b', at: cited }]
    });
    expect(linksHome(s, 'news')).toEqual({ entries: {}, links: 0, left: [] });
    expect(linkOf(apply(s, detachOps(s, 'news', true)), 'news', 'a')).toEqual(stays(cited));
  });

  it('stay for a section of a page that shows its text on some entries alone', () => {
    const s = synced({ news: [{ id: 'a', at: '/journal/a/', body: to(`${SITE}/journal/b/#plans`) }, b] });
    expect(linksHome(s, 'news').links).toBe(1);
    const nodes = Object.values(s.collections.news.settings.template!.nodes);
    const text = nodes.find((n) => JSON.stringify(n).includes('"$entry":"body"'))!;
    text.when = { $entry: 'excerpt' } as never;
    expect(linksHome(s, 'news')).toMatchObject({ links: 0, left: [{ url: `${SITE}/journal/b/#plans` }] });
  });

  it('tell posts whose addresses differ only by a query, as a WordPress site without permalinks gives them', () => {
    const posts: Post[] = [
      { id: 'b', at: '/?p=12' },
      { id: 'c', at: '/?p=13' }
    ];
    expect(brought(`${SITE}/?p=13`, posts, { at: '/?p=11' })).toEqual({ type: 'entry', target: 'en_storyc' });
    expect(brought(`${SITE}/?preview=1&p=12`, posts, { at: '/?p=11' })).toEqual({
      type: 'entry',
      target: 'en_storyb',
      query: '?preview=1'
    });
    // However its letters are escaped, an “=” in its value included.
    expect(brought(`${SITE}/?p=%31%32`, posts, { at: '/?p=11' })).toEqual({ type: 'entry', target: 'en_storyb' });
    const coded: Post[] = [{ id: 'b', at: '/?post=YWJjZA==' }];
    expect(brought(`${SITE}/?post=YWJjZA%3D%3D`, coded, { at: '/?post=x' })).toEqual({ type: 'entry', target: 'en_storyb' });
    // A parameter named “p=12” is no “p” of 12.
    expect(brought(`${SITE}/?p%3D12`, posts, { at: '/?p=11' })).toEqual(stays(`${SITE}/?p%3D12`));
    // Beside an article at the address alone, the one its query names is the one meant.
    expect(brought(`${SITE}/?p=12`, [...posts, { id: 'd', at: '/' }], { at: '/?p=11' })).toEqual({ type: 'entry', target: 'en_storyb' });
    // The site's front page is none of them.
    expect(brought(`${SITE}/`, posts, { at: '/?p=11' })).toEqual(stays(`${SITE}/`));
  });

  it('stay on the page for a place in the same text, and go by the entry from a field, which other pages show', () => {
    const own = `${SITE}/journal/a/#plans`;
    const s = synced(
      {
        news: [
          {
            id: 'a',
            at: '/journal/a/',
            body: [...to(own), ...heading('plans')],
            values: { more: { type: 'url', target: own } }
          }
        ]
      },
      { fields: { more: { type: 'link', label: 'More' } } }
    );
    const after = apply(s, detachOps(s, 'news', true));
    expect(linkOf(after, 'news', 'a')).toEqual({ type: 'anchor', target: 'plans' });
    expect(after.collections.news.entries.en_storya.values.more).toEqual({ type: 'entry', target: 'en_storya', anchor: 'plans' });
  });

  it('come home between two collections of one site whichever is detached first', () => {
    const s = synced({
      news: [{ id: 'a', at: '/a/', body: to(`${SITE}/about/#team`) }],
      info: [{ id: 'b', at: '/about/', body: [...to(`${SITE}/a/`), ...heading('team')] }]
    });
    for (const order of [
      ['news', 'info'],
      ['info', 'news']
    ]) {
      let after = s;
      for (const id of order) after = apply(after, detachOps(after, id, true));
      expect(linkOf(after, 'news', 'a')).toEqual({ type: 'entry', target: 'en_storyb', anchor: 'team' });
      expect(linkOf(after, 'info', 'b')).toEqual({ type: 'entry', target: 'en_storya' });
      expect(leftBehind(after)).toEqual([]);
      expect(after.collections.news.entries.en_storya).not.toHaveProperty('source');
    }
  });

  it('are only listed when the author keeps them, less those the website answers at its own address', () => {
    const s = synced({
      news: [
        { id: 'a', at: '/news/a/', body: to(`${SITE}/news/b/`) },
        { id: 'b', at: '/news/b/' }
      ]
    });
    const kept = apply(s, detachOps(s, 'news'));
    expect(linkOf(kept, 'news', 'a')).toEqual(stays(`${SITE}/news/b/`));
    expect(leftBehind(kept)).toEqual(['en_storya']);
    // The publication kept its domain and its addresses: the link is to this website.
    expect(leftBehind(apply(kept, [{ type: 'site.update', baseUrl: SITE }]))).toEqual([]);
    // Its index is one of them.
    const index = synced({ news: [{ id: 'a', at: '/news/a/', body: to(`${SITE}/news/`) }] });
    const local = apply(index, detachOps(index, 'news'));
    expect(leftBehind(local)).toEqual(['en_storya']);
    expect(leftBehind(apply(local, [{ type: 'site.update', baseUrl: SITE }]))).toEqual([]);
    expect(() => apply(s, [{ type: 'collection.update', collectionId: 'news', bringLinksHome: true } as EditOperation])).toThrow(
      /only as it is detached/
    );
  });

  it('go back with an undo of the detach, which takes back nothing else', () => {
    const s = synced({ news: [{ id: 'a', at: '/journal/a/', body: to(`${SITE}/journal/b/?x=1#plans`) }, b] });
    for (const bring of [true, false]) {
      const detached = apply(s, detachOps(s, 'news', bring));
      expect(syncedEntryChange(detached, s)).toBeNull();
    }
    const detached = apply(s, detachOps(s, 'news', true));
    const changed = (edit: (e: EntryDoc) => void) => {
      const was = structuredClone(detached);
      edit(was.collections.news.entries.en_storya);
      return syncedEntryChange(was, s);
    };
    const link = (e: EntryDoc) => (e.body[0] as { spans: Array<{ text: string; link: LinkValue }> }).spans[0];
    expect(changed(() => undefined)).toBeNull();
    // Words written since, or a link pointed elsewhere since, are an edit of the author's.
    expect(changed((e) => (link(e).text = 'Edited'))).toMatch(/would change the entries/);
    expect(changed((e) => (link(e).link.target = 'en_storya'))).toMatch(/would change the entries/);
    expect(changed((e) => (link(e).link = { type: 'url', target: 'https://elsewhere.example/' }))).toMatch(/would change the entries/);
    // A link home is to the place the address named, and on the page itself only for the entry's own.
    expect(changed((e) => (link(e).link = { type: 'anchor', target: 'plans' }))).toMatch(/would change the entries/);
    expect(changed((e) => delete link(e).link.anchor)).toMatch(/would change the entries/);
    expect(changed((e) => delete link(e).link.query)).toMatch(/would change the entries/);
    // Another source's sync since may have moved the article: the links still go back to what they were.
    const moved = (state: ProjectState) => {
      const out = structuredClone(state);
      const e = out.collections.news.entries.en_storyb;
      if (e.source) e.source.address = `${SITE}/journal/moved/`;
      if (e.imported) e.imported = { kind: 'source', url: `${SITE}/journal/moved/` };
      return out;
    };
    expect(syncedEntryChange(moved(detached), moved(s))).toBeNull();
    // A link to another site was never one that came home.
    const cites = synced({ news: [{ id: 'a', at: '/journal/a/', body: to('https://elsewhere.example/') }, b] });
    const edited = apply(cites, detachOps(cites, 'news', true));
    link(edited.collections.news.entries.en_storya).link = { type: 'entry', target: 'en_storyb' };
    expect(syncedEntryChange(edited, cites)).toMatch(/would change the entries/);
    // Or taken the section.
    const since = structuredClone(s);
    since.collections.news.entries.en_storyb.body = [];
    const then = structuredClone(detached);
    then.collections.news.entries.en_storyb.body = [];
    expect(syncedEntryChange(then, since)).toBeNull();
  });

  it('are asked about in the question to detach, with the addresses that stay', () => {
    expect(detachLinks({ links: 0, left: [] })).toEqual({});
    const urls = ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf'].map((f) => `${SITE}/${f}`);
    const asked = detachLinks({ links: 3, left: [...urls, urls[0]].map((url) => ({ entryId: 'en_storya', url })) });
    expect(asked.bring).toBe('Change 3 links to articles on the source’s site to go to their entries here');
    expect(asked.left).toContain('5 links go to something');
    expect(asked.left).toContain(`${urls.slice(0, 3).join(', ')} and 1 more.`);
    expect(asked.left).not.toContain(urls[3]);
  });
});
