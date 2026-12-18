/**
 * What the AI collection tools reach beyond an entry's text (#1953): an entry's address, search settings and featured
 * image alt text; link fields with every option a link can have; a collection's editorial order; one term renamed or
 * removed; and a collection's index description, page size, term archives and terms' descriptions. Each write is bound
 * to its own grant, so a batch the tool did not build is refused.
 */
import { describe, expect, it } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { executeTool, toolsForRun, type ToolHost } from '@agent/tools';
import { checkAuthority, type Authority, type AuthorityGrants } from '@agent/scope';
import { orderedEntries } from '@shared/collections';
import { archivePages } from '@shared/archives';
import { collectionsSummary } from '@agent/context';
import { collectionGrantRefusal } from '@shared/collection-grant';
import { findForbiddenShapes, toStrictSchema } from '@agent/strict-schema';
import { asksForCollection, asksForPagePerItem } from '@agent/tools';
import { selectionHasList } from '@agent/selection';
import type { InstanceNode } from '@shared/types';
import { applyContextBudget } from '@agent/budget';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectSession } from '../../src/main/project/session';

const PHOTO: AssetRecord = {
  id: 'a_kiln',
  name: 'Kiln',
  file: 'static/assets/kiln-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 10,
  width: 1200,
  height: 800,
  hash: 'h',
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
};
const SHARE: AssetRecord = { ...PHOTO, id: 'a_share', name: 'Share', file: 'static/assets/share-1a2b3c4d.jpg', hash: 'h2' };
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

/** A blog with a category and a tag on its first post, and a Team of twelve members (one a draft) with a link field. */
function site(): ProjectState {
  const s = structuredClone(createStarterState('business', 'Riverside Studio', false));
  for (const a of [PHOTO, SHARE, PDF]) s.assets.assets[a.id] = a;
  return applyOperations(s, [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'News', termId: 'news' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Events', termId: 'events' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'News', termId: 'news' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2027-03-02',
      draft: false,
      featuredImage: PHOTO.id,
      terms: { categories: ['news', 'events'], tags: ['news'] },
      body: ['Twenty makers.']
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_winter',
      title: 'Winter hours',
      publishedAt: '2026-11-14',
      draft: false,
      body: ['Closed Mondays.']
    },
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      fields: { site: { type: 'link', label: 'Website' }, role: { type: 'string', label: 'Role' } }
    },
    ...Array.from({ length: 12 }, (_, i) => ({
      type: 'entry.create',
      collectionId: 'team',
      entryId: `en_member${String(i + 1).padStart(2, '0')}`,
      title: `Member ${i + 1}`,
      publishedAt: `2026-01-${String(i + 1).padStart(2, '0')}`,
      draft: i === 11
    }))
  ] as EditOperation[]).state;
}

/** A host over a project in memory that checks each batch as the project does: the run's authority, then the tool's grant. */
function host(start: ProjectState, authority: Authority = { kind: 'site' }) {
  const limit =
    authority.kind === 'entry' ? { collectionId: authority.collectionId, entryId: authority.entryId, label: authority.label } : null;
  let state = start;
  let revision = 1;
  const batches: Array<{ ops: EditOperation[]; grant: AuthorityGrants | undefined }> = [];
  const h: ToolHost = {
    state: () => state,
    revision: () => revision,
    diagnostics: () => [],
    apply: async (ops, expected, _label, _key, grant) => {
      batches.push({ ops, grant });
      if (expected !== revision) return { ok: false, revision, error: { code: 'STALE_REVISION', message: 'stale', recoverable: true } };
      const denied = checkAuthority(state, ops, authority, grant);
      if (denied) return { ok: false, revision, error: { code: 'SCOPE_MISMATCH', message: denied, recoverable: true } };
      const refused = grant?.collectionWrite ? collectionGrantRefusal(ops, grant.collectionWrite, state.collections) : 'no grant';
      if (refused) return { ok: false, revision, error: { code: 'SCOPE_MISMATCH', message: refused, recoverable: true } };
      try {
        const r = applyOperations(state, ops);
        state = r.state;
        revision++;
        return { ok: true, revision, results: r.results };
      } catch (e) {
        return { ok: false, revision, error: { code: 'VALIDATION_FAILED', message: (e as Error).message, recoverable: true } };
      }
    },
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => '',
    entryLimit: () => limit
  };
  return { h, batches, now: () => state, bump: () => revision++ };
}

type Content = Record<string, unknown> & { ok?: boolean; error?: { code: string; message: string } };
const tool = async (h: ToolHost, name: string, args: unknown) => {
  const r = await executeTool(name, JSON.stringify(args), h, `call_${name}`);
  return { ...r, content: r.content as unknown as Content };
};
const constrained = { toolCalling: 'constrained-json' as const, contextWindowTokens: 8000 };

describe('upsert_collection_entry writes an entry’s address, search settings and featured image alt text', () => {
  it('writes each one, reads back the ones it has, and clears each with its empty value', async () => {
    // Exported with the post at its first address, which visitors know (#3093).
    const { h, now } = host({ ...site(), published: { pages: {}, entries: { '/blog/spring-open-studio/': 'en_spring' } } });
    const set = {
      slug: 'spring-studio',
      featuredImageAlt: 'The kiln at dusk',
      seoTitle: 'Spring at Riverside',
      seoDescription: 'Twenty makers open their doors.',
      socialImage: SHARE.id,
      canonical: 'https://example.org/spring/',
      noindex: true,
      searchHidden: true
    };
    const r = await tool(h, 'upsert_collection_entry', { collectionId: 'posts', entryId: 'en_spring', ...set });
    expect(r.ok, JSON.stringify(r.content)).toBe(true);
    expect(r.content).toMatchObject({ slug: 'spring-studio', route: '/blog/spring-studio/' });
    const e = now().collections.posts.entries.en_spring;
    expect(e).toMatchObject({
      slug: 'spring-studio',
      featuredImageAlt: 'The kiln at dusk',
      seo: {
        title: 'Spring at Riverside',
        description: 'Twenty makers open their doors.',
        socialImage: SHARE.id,
        canonical: 'https://example.org/spring/',
        noindex: true,
        searchHidden: true
      }
    });
    // The published post's old address keeps working.
    expect(now().site.redirects).toContainEqual(expect.objectContaining({ from: '/blog/spring-open-studio/', entryId: 'en_spring' }));
    // Read back under the names the write takes, with the text's first part; a later part is the text alone.
    const read = (await tool(h, 'read_collection_entry', { collectionId: 'posts', entryId: 'en_spring' })).content;
    expect(read).toMatchObject(set);
    // Every one cleared: the post falls back to its title, excerpt, featured image, library alt text and own address.
    const cleared = await tool(h, 'upsert_collection_entry', {
      collectionId: 'posts',
      entryId: 'en_spring',
      featuredImageAlt: null,
      seoTitle: '',
      seoDescription: '',
      socialImage: null,
      canonical: '',
      noindex: false,
      searchHidden: false
    });
    expect(cleared.ok, JSON.stringify(cleared.content)).toBe(true);
    const after = now().collections.posts.entries.en_spring;
    expect(after.featuredImageAlt).toBeUndefined();
    expect(after.seo).toBeUndefined();
    const again = (await tool(h, 'read_collection_entry', { collectionId: 'posts', entryId: 'en_spring' })).content;
    for (const k of ['featuredImageAlt', 'seoTitle', 'seoDescription', 'socialImage', 'canonical', 'noindex', 'searchHidden'])
      expect(again, k).not.toHaveProperty(k);
    expect(again.slug).toBe('spring-studio');
    // Each switch on its own.
    expect((await tool(h, 'upsert_collection_entry', { collectionId: 'posts', entryId: 'en_spring', searchHidden: true })).ok).toBe(true);
    expect(now().collections.posts.entries.en_spring.seo).toEqual({ searchHidden: true });
    const one = (await tool(h, 'read_collection_entry', { collectionId: 'posts', entryId: 'en_spring' })).content;
    expect(one.searchHidden).toBe(true);
    expect(one).not.toHaveProperty('noindex');
  });

  it('refuses an address another entry has, and a new post can be given its own', async () => {
    const { h, now } = host(site());
    const taken = await tool(h, 'upsert_collection_entry', { collectionId: 'posts', entryId: 'en_spring', slug: 'winter-hours' });
    expect(taken.ok).toBe(false);
    expect(taken.content.error?.message).toMatch(/winter-hours/);
    expect(now().collections.posts.entries.en_spring.slug).toBe('spring-open-studio');
    const made = await tool(h, 'upsert_collection_entry', {
      collectionId: 'posts',
      title: 'Autumn kiln opening',
      slug: 'autumn',
      seoTitle: 'Autumn kiln opening at Riverside'
    });
    expect(made.ok, JSON.stringify(made.content)).toBe(true);
    expect(now().collections.posts.entries[made.content.entryId as string]).toMatchObject({
      slug: 'autumn',
      seo: { title: 'Autumn kiln opening at Riverside' }
    });
  });

  it('lets a request about one post change that post’s address, and neither link a translation nor reach another (#6922)', async () => {
    const state = site();
    const pinned = toolsForRun({
      state,
      selection: null,
      capabilities: constrained,
      codeEnabled: false,
      definitionOps: false,
      entry: { collectionId: 'posts', entryId: 'en_spring' }
    });
    const upsert = pinned.tools.find((t) => t.name === 'upsert_collection_entry')!.parameters as { properties: Record<string, unknown> };
    expect(upsert.properties).toHaveProperty('slug');
    expect(upsert.properties).not.toHaveProperty('translationOf');
    expect(upsert.properties).toHaveProperty('seoTitle');
    expect(pinned.tools.map((t) => t.name)).not.toContain('reorder_collection_entries');
    expect(pinned.tools.map((t) => t.name)).not.toContain('update_collection_term');
    const { h, now } = host(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_spring', label: 'the post “Spring open studio”' });
    expect(
      (await tool(h, 'upsert_collection_entry', { collectionId: 'posts', entryId: 'en_spring', seoDescription: 'Twenty makers.' })).ok
    ).toBe(true);
    const moved = await tool(h, 'upsert_collection_entry', { collectionId: 'posts', entryId: 'en_spring', slug: 'elsewhere' });
    expect(moved.content).toMatchObject({ ok: true, slug: 'elsewhere', route: '/blog/elsewhere/' });
    expect(now().collections.posts.entries.en_spring.slug).toBe('elsewhere');
    // An address another post holds is the engine's to refuse, as ever.
    const taken = await tool(h, 'upsert_collection_entry', { collectionId: 'posts', entryId: 'en_spring', slug: 'winter-hours' });
    expect(taken.content.error?.code).toBe('VALIDATION_FAILED');
    const before = now();
    for (const [args, why] of [
      [{ entryId: 'en_winter', slug: 'winter' }, /outside the post/],
      [{ entryId: 'en_spring', slug: 'kiln', translationOf: 'en_winter' }, /Linking the post [^\n]* changes the other version too/]
    ] as const)
      expect((await tool(h, 'upsert_collection_entry', { collectionId: 'posts', ...args })).content.error).toMatchObject({
        code: 'SCOPE_MISMATCH',
        recoverable: true,
        message: expect.stringMatching(why)
      });
    expect(now()).toBe(before);
  });

  it('names the old addresses that still lead to an entry given a new one, and no other (#6922)', async () => {
    const first = '/blog/spring-open-studio/';
    // An export delivered the post at its address.
    const live = (): ProjectState => ({
      ...site(),
      published: { pages: {}, entries: { [first]: 'en_spring' } }
    });
    const move = async (h: ToolHost, slug: string, more: Record<string, unknown> = {}) => {
      const r = await tool(h, 'upsert_collection_entry', { collectionId: 'posts', entryId: 'en_spring', slug, ...more });
      expect(r.ok, JSON.stringify(r.content)).toBe(true);
      return r.content.oldAddresses;
    };
    // Published, then moved twice: the address between was never anyone's. Back at its first one, it has no old address.
    const twice = host(live()).h;
    expect(await move(twice, 'spring')).toEqual([first]);
    // The slug it has already moves nothing, so there is nothing to tell, though an old address leads to it.
    expect(await move(twice, 'spring', { title: 'Spring' })).toBeUndefined();
    expect(await move(twice, 'spring-2027')).toEqual([first]);
    expect(await move(twice, 'spring-open-studio')).toBeUndefined();
    // Published again between two moves: both addresses lead to it, the one it has just left named first.
    const again = host(live());
    await move(again.h, 'spring');
    const second = { ...again.now(), published: { pages: {}, entries: { [first]: 'en_spring', '/blog/spring/': 'en_spring' } } };
    expect(await move(host(second).h, 'spring-2027')).toEqual(['/blog/spring/', first]);
    // Never published; and a draft, which the website has no page for an old address to lead to.
    expect(await move(host(site()).h, 'spring')).toBeUndefined();
    expect(await move(host(live()).h, 'spring', { draft: true })).toBeUndefined();
    // A site that shows only its holding page serves no old address, though it keeps it for when it opens; one behind a
    // password serves them all.
    for (const visibility of ['maintenance', 'coming-soon', 'password'] as const) {
      const s = live();
      const held = host({ ...s, site: { ...s.site, visibility } });
      expect(await move(held.h, 'spring'), visibility).toEqual(visibility === 'password' ? [first] : undefined);
      expect(held.now().site.redirects, visibility).toEqual([{ from: first, entryId: 'en_spring' }]);
    }
    // An imported old address that waited for this one takes it, and leads to another post: not to this one.
    const waiting = site();
    waiting.site.redirects = [{ from: `https://old.example${first}`, oldUrl: `https://old.example${first}`, entryId: 'en_winter' }];
    const { h, now } = host(waiting);
    expect(await move(h, 'spring')).toBeUndefined();
    expect(now().site.redirects).toEqual([expect.objectContaining({ from: first, entryId: 'en_winter' })]);
  });
});

describe('link fields with every option a link has', () => {
  const linkOf = (s: ProjectState) => s.collections.team.entries.en_member01.values.site;
  const shownSite = async (h: ToolHost) =>
    (
      (await tool(h, 'read_collection_entry', { collectionId: 'team', entryId: 'en_member01' })).content.values as Array<{
        field: string;
        value: unknown;
        editorOnly?: true;
      }>
    ).find((v) => v.field === 'site');

  it('writes and reads back a download, a collection index, a new tab and a rel, each as it can be written again', async () => {
    const cases: Array<[unknown, unknown, unknown]> = [
      ['document:a_menu', { type: 'document', target: 'a_menu' }, 'document:a_menu'],
      ['collection:posts', { type: 'collection', target: 'posts' }, 'collection:posts'],
      [
        { link: 'https://example.org/', newTab: true, rel: ['nofollow', 'ugc'] },
        { type: 'url', target: 'https://example.org/', newTab: true, rel: ['nofollow', 'ugc'] },
        { link: 'https://example.org/', newTab: true, rel: ['nofollow', 'ugc'] }
      ],
      [
        { link: 'entry:en_spring?mode=briefing', newTab: true },
        { type: 'entry', target: 'en_spring', query: '?mode=briefing', newTab: true },
        { link: 'entry:en_spring?mode=briefing', newTab: true }
      ],
      [
        { link: 'collection:posts', newTab: true },
        { type: 'collection', target: 'posts', newTab: true },
        { link: 'collection:posts', newTab: true }
      ],
      [{ link: 'https://example.org/plain' }, { type: 'url', target: 'https://example.org/plain' }, 'https://example.org/plain'],
      [
        { link: 'https://example.org/paid', rel: ['sponsored'] },
        { type: 'url', target: 'https://example.org/paid', rel: ['sponsored'] },
        { link: 'https://example.org/paid', rel: ['sponsored'] }
      ],
      // Each click counted in the site's analytics (#3614), under a name or the link's own words.
      [
        { link: 'https://example.org/book', newTab: true, count: { event: '  Book   a call ' } },
        { type: 'url', target: 'https://example.org/book', newTab: true, count: { event: 'Book a call' } },
        { link: 'https://example.org/book', newTab: true, count: { event: 'Book a call' } }
      ],
      [
        { link: 'document:a_menu', count: {} },
        { type: 'document', target: 'a_menu', count: {} },
        { link: 'document:a_menu', count: {} }
      ]
    ];
    for (const [sent, stored, shown] of cases) {
      const { h, now } = host(site());
      const r = await tool(h, 'upsert_collection_entry', {
        collectionId: 'team',
        entryId: 'en_member01',
        values: [{ field: 'site', value: sent }]
      });
      expect(r.ok, `${JSON.stringify(sent)}: ${JSON.stringify(r.content)}`).toBe(true);
      expect(linkOf(now()), JSON.stringify(sent)).toEqual(stored);
      const read = await shownSite(h);
      expect(read, JSON.stringify(sent)).toEqual({ field: 'site', value: shown });
      // Read whole with field, it is the same.
      expect(
        (await tool(h, 'read_collection_entry', { collectionId: 'team', entryId: 'en_member01', field: 'site' })).content.value
      ).toEqual(shown);
      // Sent back as read, it is stored as it was.
      expect(
        (
          await tool(h, 'upsert_collection_entry', {
            collectionId: 'team',
            entryId: 'en_member01',
            values: [
              { field: 'site', value: read!.value },
              { field: 'role', value: 'Potter' }
            ]
          })
        ).ok
      ).toBe(true);
      expect(linkOf(now()), JSON.stringify(sent)).toEqual(stored);
    }
  });

  it('stops counting a link sent again without its count (#3614)', async () => {
    const { h, now } = host(site());
    const send = (value: unknown) =>
      tool(h, 'upsert_collection_entry', { collectionId: 'team', entryId: 'en_member01', values: [{ field: 'site', value }] });
    expect((await send({ link: 'https://example.org/book', newTab: true, count: { event: 'Book' } })).ok).toBe(true);
    expect(linkOf(now())).toEqual({ type: 'url', target: 'https://example.org/book', newTab: true, count: { event: 'Book' } });
    expect((await send({ link: 'https://example.org/book', newTab: true })).ok).toBe(true);
    expect(linkOf(now())).toEqual({ type: 'url', target: 'https://example.org/book', newTab: true });
  });

  it('reads a collection link stored by the editor as collection:<ID>, never its bare ID', async () => {
    const s = site();
    s.collections.team.entries.en_member01.values.site = { type: 'collection', target: 'posts' };
    const { h } = host(s);
    expect(await shownSite(h)).toEqual({ field: 'site', value: 'collection:posts' });
  });

  it('refuses options a link cannot have, and a link’s options on another kind of field', async () => {
    const start = site();
    start.collections.team.entries.en_member01.values.site = { type: 'url', target: 'https://example.org/kept' };
    const { h, now } = host(start);
    const before = now();
    const bad = async (value: unknown, message: RegExp) => {
      const r = await tool(h, 'upsert_collection_entry', {
        collectionId: 'team',
        entryId: 'en_member01',
        values: [{ field: value && typeof value === 'object' && 'role' in value ? 'role' : 'site', value }]
      });
      expect(r.ok, JSON.stringify(value)).toBe(false);
      expect(r.content.error?.message, JSON.stringify(value)).toMatch(message);
    };
    await bad({ link: 'document:a_menu', newTab: true }, /opens no tab/);
    await bad({ link: 'mailto:ana@example.org', rel: ['sponsored'] }, /only a web address/);
    await bad({ link: 'document:a_nothing' }, /not in the library/);
    await bad({ link: 'document:a_menu', rel: ['nofollow'] }, /only a web address/);
    await bad({ link: '   ', newTab: true }, /send an address/);
    await bad({ link: 'mailto:ana@example.org', count: {} }, /clicks counted/);
    await bad({ link: 'https://example.org/', count: { event: 'x'.repeat(51) } }, /count|event|50/);
    await bad({ link: 'https://example.org/', count: { name: 'Book' } }, /count|name/);
    const asRole = await tool(h, 'upsert_collection_entry', {
      collectionId: 'team',
      entryId: 'en_member01',
      values: [{ field: 'role', value: { link: 'https://example.org/' } }]
    });
    expect(asRole.content.error?.message).toMatch(/“role” is a string field/);
    expect(now()).toBe(before);
  });
});

describe('reorder_collection_entries', () => {
  const order = (s: ProjectState) => orderedEntries(s.collections.team).map((e) => e.id);

  it('puts the entries named first and keeps every other one in its order after them, drafts and later pages included', async () => {
    const { h, now, batches } = host(site());
    const start = order(now());
    expect(start).toHaveLength(12);
    const r = await tool(h, 'reorder_collection_entries', { collectionId: 'team', entryIds: ['en_member03'] });
    expect(r.ok, JSON.stringify(r.content)).toBe(true);
    expect(order(now())).toEqual(['en_member03', ...start.filter((id) => id !== 'en_member03')]);
    expect(batches.at(-1)!.grant).toEqual({ collectionWrite: { kind: 'order', collectionId: 'team', entryIds: order(now()) } });
    expect(r.content.order).toBe('manual');
    expect((r.content.first as Array<{ entryId: string }>)[0].entryId).toBe('en_member03');
    expect(collectionsSummary(now()).find((c) => c.id === 'team')).toMatchObject({ order: 'manual' });
    // Two more, first in the order given, ahead of the order it has now.
    const was = order(now());
    expect((await tool(h, 'reorder_collection_entries', { collectionId: 'team', entryIds: ['en_member12', 'en_member01'] })).ok).toBe(true);
    expect(order(now())).toEqual(['en_member12', 'en_member01', ...was.filter((id) => id !== 'en_member12' && id !== 'en_member01')]);
    // null goes back to newest first, and keeps no order of its own.
    const reset = await tool(h, 'reorder_collection_entries', { collectionId: 'team', entryIds: null });
    expect(reset.content.order).toBe('newest first');
    expect(batches.at(-1)!.grant).toEqual({ collectionWrite: { kind: 'order', collectionId: 'team', entryIds: null } });
    expect(now().collections.team.settings.entryOrder).toBeUndefined();
    expect(order(now())).toEqual(start);
  });

  it('refuses an entry the collection lacks, one named twice, and a synced collection, changing nothing', async () => {
    const s = applyOperations(site(), [
      {
        type: 'source.upsert',
        sourceId: 'team-api',
        name: 'Team API',
        adapter: 'rest',
        collectionId: 'team',
        config: { url: 'https://api.example.test/team' }
      }
    ] as EditOperation[]).state;
    // As a sync leaves it: its entries are the source's.
    s.collections.team.settings.sourceId = 'team-api';
    const { h, now } = host(site());
    for (const entryIds of [['en_spring'], ['en_member01', 'en_member01']]) {
      const r = await tool(h, 'reorder_collection_entries', { collectionId: 'team', entryIds });
      expect(r.ok, JSON.stringify(entryIds)).toBe(false);
      expect(r.content.error?.code).toBe('VALIDATION_FAILED');
    }
    expect(now().collections.team.settings.entryOrder).toBeUndefined();
    const synced = host(s);
    expect(
      (await tool(synced.h, 'reorder_collection_entries', { collectionId: 'team', entryIds: ['en_member01'] })).content.error?.code
    ).toBe('SCOPE_MISMATCH');
    // Refused before any batch is sent.
    expect(synced.batches).toHaveLength(0);
    expect(synced.now().collections.team.settings.entryOrder).toBeUndefined();
  });

  it('plans from the revision it read, so an entry added meanwhile is never left out', async () => {
    const t = host(site());
    // The host's revision moves on between the read and the write, as another edit would: the batch is refused whole.
    const real = t.h.apply;
    t.h.apply = async (ops, expected, ...rest) => {
      t.bump();
      return real(ops, expected, ...rest);
    };
    const r = await tool(t.h, 'reorder_collection_entries', { collectionId: 'team', entryIds: ['en_member03'] });
    expect(r.content.error?.code).toBe('STALE_REVISION');
    expect(t.now().collections.team.settings.entryOrder).toBeUndefined();
  });

  it('its grant lets only that one reorder through', () => {
    const s = site();
    const ids = Object.keys(s.collections.team.entries);
    const grant = { kind: 'order' as const, collectionId: 'team', entryIds: ids };
    const reorder = { type: 'entry.reorder', collectionId: 'team', entryIds: ids } as EditOperation;
    expect(collectionGrantRefusal([reorder], grant, s.collections)).toBeNull();
    // Another order of the same entries, or newest first, is not the one planned.
    expect(collectionGrantRefusal([{ ...reorder, entryIds: [...ids].reverse() } as EditOperation], grant, s.collections)).toMatch(
      /only the order it planned/
    );
    expect(collectionGrantRefusal([{ ...reorder, entryIds: null } as EditOperation], grant, s.collections)).toMatch(
      /only the order it planned/
    );
    expect(
      collectionGrantRefusal([{ ...reorder, entryIds: null } as EditOperation], { ...grant, entryIds: null }, s.collections)
    ).toBeNull();
    const synced = structuredClone(s);
    synced.collections.team.settings.sourceId = 'team-api';
    expect(collectionGrantRefusal([reorder], grant, synced.collections)).toMatch(/synced/);
    expect(collectionGrantRefusal([reorder, reorder], grant, s.collections)).toMatch(/only the order/);
    expect(
      collectionGrantRefusal(
        [{ type: 'entry.reorder', collectionId: 'posts', entryIds: ['en_spring', 'en_winter'] } as EditOperation],
        grant,
        s.collections
      )
    ).toMatch(/only the order/);
    expect(
      collectionGrantRefusal(
        [{ type: 'entry.update', collectionId: 'team', entryId: 'en_member01', title: 'X' } as EditOperation],
        grant,
        s.collections
      )
    ).toMatch(/only the order/);
  });
});

describe('update_collection_term', () => {
  it('renames a term, moving its ID and archive address with the name as the manager does, and removes one from every entry filed under it (#2820)', async () => {
    const start = site();
    const about = Object.values(start.pages).find((p) => p.route === '/about/')!;
    const linked = applyOperations(start, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: about.id },
        componentId: 'content.text',
        props: { body: ['Read [the news](collection:posts/categories/news).'] }
      } as EditOperation
    ]).state;
    const { h, now, batches } = host(linked);
    const routeOf = (term: string) =>
      archivePages(now()).find((p) => p.collectionId === 'posts' && p.page === 1 && p.term?.taxonomy === 'categories' && p.term.id === term)
        ?.route;
    const before = routeOf('news');
    expect(before).toMatch(/\/news\/$/);
    const r = await tool(h, 'update_collection_term', {
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'news',
      action: 'rename',
      label: 'Studio news'
    });
    expect(r.ok, JSON.stringify(r.content)).toBe(true);
    const categories = now().collections.posts.settings.taxonomies.categories.terms;
    expect(categories).not.toHaveProperty('news');
    expect(categories['studio-news'].label).toBe('Studio news');
    // The tag with the same ID is another term, and keeps its name and ID.
    expect(now().collections.posts.settings.taxonomies.tags.terms.news.label).toBe('News');
    // The post filed under it follows it, the link to its archive too, and its archive is at the new address.
    expect(now().collections.posts.entries.en_spring.terms).toEqual({ categories: ['studio-news', 'events'], tags: ['news'] });
    expect(JSON.stringify(now().pages[about.id])).toContain('"term":{"taxonomy":"categories","id":"studio-news"}');
    expect(JSON.stringify(now().pages[about.id])).not.toContain('"id":"news"');
    const after = routeOf('studio-news');
    expect(after).toBe(before!.replace(/news\/$/, 'studio-news/'));
    expect(routeOf('news')).toBeUndefined();
    expect(r.content).toMatchObject({
      termId: 'studio-news',
      previousTermId: 'news',
      label: 'Studio news',
      archive: after,
      previousArchive: before
    });
    // In one step, bound to the ID it planned.
    expect(batches.at(-1)!.ops).toEqual([
      {
        type: 'collection.renameTerm',
        collectionId: 'posts',
        taxonomyId: 'categories',
        termId: 'news',
        label: 'Studio news',
        newTermId: 'studio-news'
      }
    ]);
    expect(batches.at(-1)!.grant).toEqual({
      collectionWrite: {
        kind: 'term',
        collectionId: 'posts',
        taxonomyId: 'categories',
        termId: 'news',
        action: 'rename',
        label: 'Studio news',
        newTermId: 'studio-news'
      }
    });
    const gone = await tool(h, 'update_collection_term', {
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'events',
      action: 'remove'
    });
    expect(gone.ok, JSON.stringify(gone.content)).toBe(true);
    expect(now().collections.posts.settings.taxonomies.categories.terms).not.toHaveProperty('events');
    expect(now().collections.posts.entries.en_spring.terms).toEqual({ categories: ['studio-news'], tags: ['news'] });
  });

  it('keeps the address when asked, and changes the address alone or to a chosen ID (#2820)', async () => {
    const { h, now } = host(site());
    const routeOf = (term: string) =>
      archivePages(now()).find((p) => p.collectionId === 'posts' && p.page === 1 && p.term?.taxonomy === 'categories' && p.term.id === term)
        ?.route;
    const kept = await tool(h, 'update_collection_term', {
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'news',
      action: 'rename',
      label: 'Studio news',
      newTermId: 'news'
    });
    expect(kept.ok, JSON.stringify(kept.content)).toBe(true);
    expect(now().collections.posts.settings.taxonomies.categories.terms.news.label).toBe('Studio news');
    expect(kept.content).toMatchObject({ termId: 'news', archive: routeOf('news') });
    expect(kept.content).not.toHaveProperty('previousTermId');
    // The address alone, later: the name stays.
    const moved = await tool(h, 'update_collection_term', {
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'news',
      action: 'rename',
      newTermId: 'studio-news'
    });
    expect(moved.ok, JSON.stringify(moved.content)).toBe(true);
    expect(now().collections.posts.settings.taxonomies.categories.terms['studio-news'].label).toBe('Studio news');
    expect(now().collections.posts.entries.en_spring.terms.categories).toEqual(['studio-news', 'events']);
    expect(moved.content).toMatchObject({ termId: 'studio-news', previousTermId: 'news', archive: routeOf('studio-news') });
    expect(routeOf('studio-news')).toMatch(/\/studio-news\/$/);
    // A name it already has and the ID it already has change nothing.
    const same = await tool(h, 'update_collection_term', {
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'studio-news',
      action: 'rename',
      label: 'Studio news'
    });
    expect(same.content.note).toMatch(/Nothing to change/);
    expect(same).not.toHaveProperty('mutated');
    // A name whose own ID is taken by an entry's leftover filing takes the next free one, as the manager's would.
    const leftover = await tool(h, 'update_collection_term', {
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'events',
      action: 'rename',
      label: 'Fairs',
      newTermId: 'events'
    });
    expect(leftover.ok).toBe(true);
    const ghost = structuredClone(now());
    ghost.collections.posts.entries.en_winter.terms = { categories: ['fairs'] };
    const g = host(ghost);
    const derived = await tool(g.h, 'update_collection_term', {
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'events',
      action: 'rename',
      label: 'Fairs!'
    });
    expect(derived.ok, JSON.stringify(derived.content)).toBe(true);
    expect(derived.content.termId).toBe('fairs-2');
    // A name kept with an ID it does not spell keeps that ID: nothing to change.
    const bulletin = await tool(g.h, 'update_collection_term', {
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'fairs-2',
      action: 'rename',
      label: 'Fairs!'
    });
    expect(bulletin.content.note).toMatch(/Nothing to change/);
    // With term archives off, a published post filed under it still gives no address, and the result says why.
    expect((await tool(h, 'define_collection', { action: 'update', collectionId: 'posts', termArchives: false })).ok).toBe(true);
    const quiet = await tool(h, 'update_collection_term', {
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'studio-news',
      action: 'rename',
      label: 'Local news'
    });
    expect(quiet.ok, JSON.stringify(quiet.content)).toBe(true);
    expect(quiet.content).toMatchObject({ termId: 'local-news', archive: null, previousArchive: null });
    expect(quiet.content.note).toMatch(/no archive pages for its terms/);
  });

  it('refuses a grouping or term the collection lacks, a rename without a name and a removal with one', async () => {
    const { h, now } = host(site());
    const before = now();
    const bad = async (args: Record<string, unknown>, message: RegExp) => {
      const r = await tool(h, 'update_collection_term', {
        collectionId: 'posts',
        taxonomyId: 'categories',
        termId: 'news',
        action: 'rename',
        ...args
      });
      expect(r.ok, JSON.stringify(args)).toBe(false);
      expect(r.content.error?.message, JSON.stringify(args)).toMatch(message);
    };
    await bad({ taxonomyId: 'skills', label: 'X' }, /no grouping "skills"\. Its groupings: categories, tags/);
    await bad({ termId: 'gone', label: 'X' }, /no term "gone"\. Its terms: news \(News\), events \(Events\)/);
    await bad({}, /needs the new name/);
    await bad({ label: '   ' }, /needs the new name/);
    await bad({ action: 'remove', label: 'X' }, /takes no name/);
    await bad({ action: 'remove', newTermId: 'x' }, /takes no name or ID/);
    await bad({ newTermId: 'Not An ID' }, /not a term ID/);
    await bad({ label: 'X', newTermId: 'events' }, /another term of “Categories” already has the ID "events"/);
    expect(now()).toBe(before);
  });

  it('its grant lets only that one term change through, as asked', () => {
    const s = site();
    const rename = {
      kind: 'term' as const,
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'news',
      action: 'rename' as const,
      label: 'Studio news',
      newTermId: 'news'
    };
    const op = {
      type: 'collection.renameTerm',
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'news',
      label: 'Studio news',
      newTermId: 'news'
    } as EditOperation;
    expect(collectionGrantRefusal([op], rename, s.collections)).toBeNull();
    // A new ID would move the archive's address; another term, grouping or action is not the one asked about.
    expect(collectionGrantRefusal([{ ...op, newTermId: 'studio-news' } as EditOperation], rename, s.collections)).toMatch(
      /only the one term/
    );
    expect(collectionGrantRefusal([{ ...op, newTermId: undefined } as EditOperation], rename, s.collections)).toMatch(/only the one term/);
    expect(collectionGrantRefusal([{ ...op, taxonomyId: 'tags' } as EditOperation], rename, s.collections)).toMatch(/only the one term/);
    expect(collectionGrantRefusal([{ ...op, termId: 'events', newTermId: 'news' } as EditOperation], rename, s.collections)).toMatch(
      /only the one term/
    );
    expect(collectionGrantRefusal([{ ...op, collectionId: 'team' } as EditOperation], rename, s.collections)).toMatch(/only the one term/);
    expect(collectionGrantRefusal([{ ...op, label: 'Other news' } as EditOperation], rename, s.collections)).toMatch(/only the one term/);
    expect(
      collectionGrantRefusal(
        [{ type: 'collection.removeTerm', collectionId: 'posts', taxonomyId: 'categories', termId: 'news' } as EditOperation],
        rename,
        s.collections
      )
    ).toMatch(/only the one term/);
    expect(collectionGrantRefusal([op, op], rename, s.collections)).toMatch(/only the one term/);
    expect(
      collectionGrantRefusal(
        [{ type: 'collection.removeTerm', collectionId: 'posts', taxonomyId: 'categories', termId: 'news' } as EditOperation],
        { kind: 'term', collectionId: 'posts', taxonomyId: 'categories', termId: 'news', action: 'remove' },
        s.collections
      )
    ).toBeNull();
    // A rename planned with a new ID lets that ID through, and no other: not the old one, nor one left for the engine to pick.
    const moved = { ...rename, newTermId: 'studio-news' };
    expect(collectionGrantRefusal([{ ...op, newTermId: 'studio-news' } as EditOperation], moved, s.collections)).toBeNull();
    expect(collectionGrantRefusal([op], moved, s.collections)).toMatch(/only the one term/);
    expect(collectionGrantRefusal([{ ...op, newTermId: 'studio' } as EditOperation], moved, s.collections)).toMatch(/only the one term/);
    expect(collectionGrantRefusal([{ ...op, newTermId: undefined } as EditOperation], moved, s.collections)).toMatch(/only the one term/);
    expect(
      collectionGrantRefusal([{ ...op, newTermId: 'studio-news', label: 'Other news' } as EditOperation], moved, s.collections)
    ).toMatch(/only the one term/);
    // A rename grant that names no ID allows no rename, not even one keeping the ID.
    expect(collectionGrantRefusal([op], { ...rename, newTermId: undefined }, s.collections)).toMatch(/only the one term/);
  });
});

describe('define_collection sets a collection’s index and its terms’ descriptions', () => {
  it('sets the index description, page size and term archives on create and update', async () => {
    const { h, now } = host(site());
    const made = await tool(h, 'define_collection', {
      action: 'create',
      collectionId: 'projects',
      name: 'Projects',
      description: 'Kilns we have built.',
      pageSize: 6,
      termArchives: false
    });
    expect(made.ok, JSON.stringify(made.content)).toBe(true);
    expect(now().collections.projects.settings).toMatchObject({ description: 'Kilns we have built.', pageSize: 6, termArchives: false });
    // read_project shows them, so a later call knows what the index has.
    expect(collectionsSummary(now()).find((c) => c.id === 'projects')).toMatchObject({
      description: 'Kilns we have built.',
      pageSize: 6,
      termArchives: false
    });
    expect(
      (
        await tool(h, 'define_collection', {
          action: 'update',
          collectionId: 'projects',
          description: '',
          pageSize: 100,
          termArchives: true
        })
      ).ok
    ).toBe(true);
    expect(now().collections.projects.settings).toMatchObject({ pageSize: 100, termArchives: true });
    expect((await tool(h, 'define_collection', { action: 'update', collectionId: 'projects', termArchives: false })).ok).toBe(true);
    expect(now().collections.projects.settings).toMatchObject({ pageSize: 100, termArchives: false });
    expect(now().collections.projects.settings.description ?? '').toBe('');
    for (const pageSize of [0, 101])
      expect((await tool(h, 'define_collection', { action: 'update', collectionId: 'projects', pageSize })).ok, String(pageSize)).toBe(
        false
      );
  });

  it('sets and clears one category’s description, keeping every other category’s and the tag with the same ID', async () => {
    const start = site();
    start.collections.posts.settings.taxonomies.tags.terms.news = { label: 'News', description: 'Imported tag words.' };
    const { h, now } = host(start);
    const set = await tool(h, 'define_collection', {
      action: 'update',
      collectionId: 'posts',
      categoryDescriptions: [
        { termId: 'news', description: 'Studio news.' },
        { termId: 'events', description: 'What is on.' }
      ]
    });
    expect(set.ok, JSON.stringify(set.content)).toBe(true);
    const terms = () => now().collections.posts.settings.taxonomies;
    expect(terms().categories.terms).toEqual({
      news: { label: 'News', description: 'Studio news.' },
      events: { label: 'Events', description: 'What is on.' }
    });
    expect(terms().tags.terms.news).toEqual({ label: 'News', description: 'Imported tag words.' });
    // One cleared with "", the other kept; a grouping relabelled in the same call keeps its terms.
    expect(
      (
        await tool(h, 'define_collection', {
          action: 'update',
          collectionId: 'posts',
          taxonomies: [{ id: 'categories', label: 'Topics' }],
          categoryDescriptions: [{ termId: 'news', description: '' }]
        })
      ).ok
    ).toBe(true);
    expect(terms().categories).toEqual({
      label: 'Topics',
      terms: { news: { label: 'News' }, events: { label: 'Events', description: 'What is on.' } }
    });
    expect(now().collections.posts.entries.en_spring.terms).toEqual({ categories: ['news', 'events'], tags: ['news'] });
  });

  it('refuses a category the collection lacks (a tag included), and one named twice', async () => {
    const { h, now } = host(site());
    const before = now();
    const bad = async (rows: unknown[], message: RegExp) => {
      const r = await tool(h, 'define_collection', { action: 'update', collectionId: 'posts', categoryDescriptions: rows });
      expect(r.ok, JSON.stringify(rows)).toBe(false);
      expect(r.content.error?.message, JSON.stringify(rows)).toMatch(message);
    };
    await bad([{ termId: 'gone', description: 'X' }], /no category "gone"\. Its categories: news, events/);
    await bad(
      [
        { termId: 'news', description: 'X' },
        { termId: 'news', description: 'Y' }
      ],
      /given twice/
    );
    expect(now()).toBe(before);
  });
});

describe('where the new tools are offered', () => {
  it('a whole-site run gets them beside the post tool, with grammar-safe schemas; a page or a question does not', () => {
    const state = site();
    // A small model's site run is offered them once it opens their groups (#5496): the entries' tools with
    // collection_entries, a term's with collection_schema.
    const closed = toolsForRun({ state, selection: null, capabilities: constrained, codeEnabled: false, definitionOps: false });
    for (const n of ['upsert_collection_entry', 'reorder_collection_entries', 'update_collection_term'])
      expect(
        closed.tools.map((t) => t.name),
        n
      ).not.toContain(n);
    const entriesOnly = toolsForRun({
      state,
      selection: null,
      capabilities: constrained,
      codeEnabled: false,
      definitionOps: false,
      collectionEntriesRequest: true
    }).tools.map((t) => t.name);
    expect(entriesOnly).toEqual(expect.arrayContaining(['upsert_collection_entry', 'reorder_collection_entries']));
    expect(entriesOnly).not.toContain('update_collection_term');
    const siteRun = toolsForRun({
      state,
      selection: null,
      capabilities: constrained,
      codeEnabled: false,
      definitionOps: false,
      collectionEntriesRequest: true,
      collectionSchemaRequest: true
    });
    const names = siteRun.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['upsert_collection_entry', 'reorder_collection_entries', 'update_collection_term']));
    for (const t of siteRun.tools.filter((x) =>
      ['upsert_collection_entry', 'reorder_collection_entries', 'update_collection_term', 'define_collection'].includes(x.name)
    )) {
      expect(findForbiddenShapes(toStrictSchema(t.parameters)), t.name).toEqual([]);
      expect(t.brief, t.name).toBeTruthy();
    }
    // With entries alone, the run names only the collections there are.
    const reorder = toolsForRun({
      state,
      selection: null,
      capabilities: constrained,
      codeEnabled: false,
      definitionOps: false,
      collectionEntriesRequest: true
    }).tools.find((t) => t.name === 'reorder_collection_entries')!.parameters as {
      properties: Record<string, { enum?: string[] }>;
    };
    expect(reorder.properties.collectionId.enum).toEqual(['posts', 'team']);
    const page = toolsForRun({
      state,
      selection: null,
      capabilities: constrained,
      codeEnabled: false,
      definitionOps: false,
      page: { route: '/' }
    });
    const ask = toolsForRun({ state, selection: null, capabilities: constrained, codeEnabled: false, definitionOps: false, ask: true });
    for (const run of [page, ask]) expect(run.tools.map((t) => t.name)).not.toContain('reorder_collection_entries');
    for (const run of [page, ask]) expect(run.tools.map((t) => t.name)).not.toContain('update_collection_term');
  });
});

describe('reads the new tools make out of date, in the context budget', () => {
  const user = (text: string): import('@agent/types').CanonicalItem => ({ kind: 'user', text });
  const asks = (id: string, name: string, args: unknown): import('@agent/types').CanonicalItem => ({
    kind: 'assistant',
    text: '',
    toolCalls: [{ id, name, arguments: JSON.stringify(args) }]
  });
  const answer = (id: string, name: string, content: unknown): import('@agent/types').CanonicalItem => ({
    kind: 'tool_result',
    callId: id,
    name,
    content: JSON.stringify(content)
  });
  const list = (collectionId: string) => ({
    revision: 1,
    collectionId,
    total: 12,
    offset: 0,
    next: 10,
    entries: [{ entryId: 'en_member01', title: 'x'.repeat(6000) }]
  });
  const read = (collectionId: string, entryId: string) => ({
    revision: 1,
    collectionId,
    entryId,
    title: 'T',
    categories: ['News'],
    format: 'markdown',
    length: 3000,
    offset: 0,
    next: null,
    text: 'y'.repeat(6000)
  });
  const superseded = (item: unknown) =>
    typeof (JSON.parse((item as { content: string }).content) as { superseded?: unknown }).superseded === 'string';

  it('gives up a list of a collection once it is reordered, and a post’s read once one of its terms is renamed, keeping the others', () => {
    const items = [
      user('Put Member 3 first in Team, and rename News'),
      asks('a', 'list_collection_entries', { collectionId: 'team' }),
      answer('a', 'list_collection_entries', list('team')),
      asks('b', 'list_collection_entries', { collectionId: 'posts' }),
      answer('b', 'list_collection_entries', list('posts')),
      asks('c', 'read_collection_entry', { collectionId: 'posts', entryId: 'en_spring' }),
      answer('c', 'read_collection_entry', read('posts', 'en_spring')),
      asks('d', 'read_collection_entry', { collectionId: 'team', entryId: 'en_member01' }),
      answer('d', 'read_collection_entry', read('team', 'en_member01')),
      asks('e', 'reorder_collection_entries', { collectionId: 'team', entryIds: ['en_member03'] }),
      answer('e', 'reorder_collection_entries', { ok: true, revision: 2, collectionId: 'team', order: 'manual', first: [] }),
      asks('f', 'update_collection_term', {
        collectionId: 'posts',
        taxonomyId: 'categories',
        termId: 'news',
        action: 'rename',
        label: 'Studio news'
      }),
      answer('f', 'update_collection_term', {
        ok: true,
        revision: 3,
        collectionId: 'posts',
        taxonomyId: 'categories',
        termId: 'news',
        label: 'Studio news'
      }),
      asks('g', 'read_project', {}),
      answer('g', 'read_project', { revision: 3, ok: true }),
      asks('h', 'read_project', {}),
      answer('h', 'read_project', { revision: 3, ok: true })
    ];
    applyContextBudget(items, {
      system: 'system',
      tools: [],
      capabilities: { contextWindowTokens: 4000, maxOutputTokens: 500 },
      isMutation: (n) => n === 'reorder_collection_entries' || n === 'update_collection_term',
      revision: 3
    });
    expect(superseded(items[2])).toBe(true); // the Team list, reordered since
    expect(superseded(items[4])).toBe(false); // the Posts list: its order stayed
    expect(superseded(items[6])).toBe(true); // a post's read naming a renamed term
    expect(superseded(items[8])).toBe(false); // a Team member's read: Team's terms stayed
  });
});

describe('the project checks the new grants itself', () => {
  it('refuses a reorder or a term change without its grant, with another one, or beside anything else, applying nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-reach-'));
    try {
      const s = await ProjectSession.create(dir, site());
      const ai = { label: 'AI', source: 'ai' as const };
      const ids = orderedEntries(s.state.collections.team)
        .map((e) => e.id)
        .reverse();
      const reorder = { type: 'entry.reorder', collectionId: 'team', entryIds: ids } as EditOperation;
      const rename = {
        type: 'collection.renameTerm',
        collectionId: 'posts',
        taxonomyId: 'categories',
        termId: 'news',
        label: 'Studio news',
        newTermId: 'news'
      } as EditOperation;
      const before = structuredClone(s.state.collections);
      const revision = s.revision;
      const refused = async (ops: EditOperation[], collectionWrite?: Parameters<typeof collectionGrantRefusal>[1]) => {
        const r = await s.apply({ operations: ops }, { ...ai, ...(collectionWrite ? { collectionWrite } : {}) });
        expect(r, JSON.stringify(ops)).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
      };
      await refused([reorder]);
      await refused([rename]);
      await refused([reorder], {
        kind: 'term',
        collectionId: 'team',
        taxonomyId: 'categories',
        termId: 'news',
        action: 'rename',
        label: 'Studio news',
        newTermId: 'news'
      });
      await refused([rename], { kind: 'order', collectionId: 'posts', entryIds: null });
      await refused([reorder, rename], { kind: 'order', collectionId: 'team', entryIds: ids });
      await refused([rename], { kind: 'term', collectionId: 'posts', taxonomyId: 'categories', termId: 'news', action: 'remove' });
      expect(s.state.collections).toEqual(before);
      expect(s.revision).toBe(revision);
      // Each tool's own batch lands.
      expect(
        (await s.apply({ operations: [reorder] }, { ...ai, collectionWrite: { kind: 'order', collectionId: 'team', entryIds: ids } })).error
      ).toBeUndefined();
      expect(s.state.collections.team.settings.entryOrder).toEqual(ids);
      expect(
        (
          await s.apply(
            { operations: [rename] },
            {
              ...ai,
              collectionWrite: {
                kind: 'term',
                collectionId: 'posts',
                taxonomyId: 'categories',
                termId: 'news',
                action: 'rename',
                label: 'Studio news',
                newTermId: 'news'
              }
            }
          )
        ).error
      ).toBeUndefined();
      expect(s.state.collections.posts.settings.taxonomies.categories.terms.news.label).toBe('Studio news');
      // A rename that moves the ID is one step: one undo puts the term, its entries and its ID back (#2820).
      const moved = {
        type: 'collection.renameTerm',
        collectionId: 'posts',
        taxonomyId: 'categories',
        termId: 'news',
        label: 'Local news',
        newTermId: 'local-news'
      } as EditOperation;
      await refused([moved], {
        kind: 'term',
        collectionId: 'posts',
        taxonomyId: 'categories',
        termId: 'news',
        action: 'rename',
        label: 'Local news',
        newTermId: 'news'
      });
      const renamed = structuredClone(s.state.collections.posts);
      expect(
        (
          await s.apply(
            { operations: [moved] },
            {
              ...ai,
              collectionWrite: {
                kind: 'term',
                collectionId: 'posts',
                taxonomyId: 'categories',
                termId: 'news',
                action: 'rename',
                label: 'Local news',
                newTermId: 'local-news'
              }
            }
          )
        ).error
      ).toBeUndefined();
      expect(s.state.collections.posts.entries.en_spring.terms.categories).toEqual(['local-news', 'events']);
      expect(s.state.collections.posts.settings.taxonomies.categories.terms['local-news'].label).toBe('Local news');
      expect((await s.undo()).error).toBeUndefined();
      expect(s.state.collections.posts).toEqual(renamed);
      await s.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a small model’s request about a collection’s index or terms', () => {
  it('counts as a collection request in a project with one, so define_collection is offered', () => {
    const state = site();
    for (const text of ['Disable tag archives', 'Show six items per archive page', 'Rename the News category', 'Remove the unused tags'])
      expect(asksForCollection(text, state), text).toBe(true);
    // A project without a collection has no index or terms to change.
    const plain = createStarterState('business', 'Riverside Studio', false);
    expect(asksForCollection('Disable tag archives', plain)).toBe(false);
    for (const text of ['Make the hero teal', 'Add meta tags', 'Archive this page', 'Alphabetize the category labels in this menu'])
      expect(asksForCollection(text, state), text).toBe(false);
    expect(asksForCollection('Turn on pagination', state)).toBe(true);
  });

  it('a run that can make a collection gets the order and term tools only once the project has one', () => {
    const plain = createStarterState('business', 'Riverside Studio', false);
    const native = { toolCalling: 'native' as const, contextWindowTokens: 200000 };
    const empty = toolsForRun({ state: plain, selection: null, capabilities: native, codeEnabled: false, definitionOps: false }).tools.map(
      (t) => t.name
    );
    expect(empty).toContain('upsert_collection_entry');
    expect(empty).not.toContain('reorder_collection_entries');
    expect(empty).not.toContain('update_collection_term');
    const open = toolsForRun({ state: site(), selection: null, capabilities: native, codeEnabled: false, definitionOps: false }).tools;
    const reorder = open.find((t) => t.name === 'reorder_collection_entries')!.parameters as {
      properties: Record<string, { enum?: string[]; type?: string }>;
    };
    // Offered define_collection, it names any collection, the one the run makes included (#1952).
    expect(reorder.properties.collectionId.enum).toBeUndefined();
    expect(open.map((t) => t.name)).toContain('update_collection_term');
  });
});

describe('a request for a page for each item of a list (#2536)', () => {
  const plain = () => createStarterState('business', 'Riverside Studio', false);
  /** The About page and its sections by component: the Team grid and the intro above it. */
  const about = (s: ProjectState) => {
    const page = Object.values(s.pages).find((p) => p.route === '/about/')!;
    const by = (definitionId: string) =>
      page.rootIds.find((id) => {
        const n = page.nodes[id];
        return n.kind === 'instance' && n.definitionId === definitionId;
      })!;
    return { page, grid: by('foundation.team.grid'), intro: by('foundation.intro.page') };
  };
  const target = (s: ProjectState, nodeId: string) => ({
    owner: { kind: 'page' as const, id: about(s).page.id },
    instancePath: [],
    nodeId
  });
  const small = [
    ['a grammar-constrained model', { toolCalling: 'constrained-json' as const, contextWindowTokens: 8000 }],
    ['a small native model', { toolCalling: 'native' as const, contextWindowTokens: 8000 }]
  ] as const;
  const names = (opts: Partial<Parameters<typeof toolsForRun>[0]>, state = plain()) =>
    toolsForRun({ state, selection: null, capabilities: small[0][1], codeEnabled: false, definitionOps: false, ...opts }).tools.map(
      (t) => t.name
    );

  it('reads the generic ways of asking for one, in a project with no collection', () => {
    const state = plain();
    expect(Object.keys(state.collections ?? {})).toEqual([]);
    for (const text of [
      'hey, please add a page for each one of these',
      'Create a new page for every team member',
      'make one page per card',
      'Add separate pages for each of them',
      'Give each person their own profile page',
      'Can each service have its own page?',
      'Set up a detail page for every project',
      'A page per service, please',
      'Turn these cards into individual pages',
      'Give each one a page of its own',
      'Create separate pages for all our services',
      'Create a page for each beginner language course'
    ])
      expect([asksForPagePerItem(text), asksForCollection(text, state)], text).toEqual([true, true]);
    // One page, a list on a page, or a page per language is not.
    for (const text of [
      'Add a page',
      'Add a page with a card for each service',
      'Add a page for all our FAQs',
      'Create a page for each language',
      'Create a page for each target language',
      'Add a page for each of the supported languages',
      'Make a page per locale',
      'Can each language have its own page?',
      'Show six items per page',
      'Each card links to the contact page',
      'Add an about page for the team'
    ])
      expect([asksForPagePerItem(text), asksForCollection(text, state)], text).toEqual([false, false]);
  });

  it.each(small)(
    'offers %s define_collection and connect_collection_list for one, widened from the Team grid or not',
    (_, capabilities) => {
      const state = plain();
      for (const opts of [
        { collectionSchemaRequest: true, collectionEntriesRequest: true },
        { widened: target(state, about(state).grid) }
      ]) {
        const offered = names({ capabilities, ...opts }, state);
        expect(offered, JSON.stringify(opts)).toEqual(
          expect.arrayContaining(['define_collection', 'connect_collection_list', 'upsert_collection_entry'])
        );
      }
      // Widened from the grid alone, its window keeps room: a collection's layouts wait for a request about one.
      // The site has no collection yet: its layouts name the one it makes, beside define_collection (#5496).
      expect(names({ capabilities, collectionSchemaRequest: true, collectionLayoutRequest: true }, state)).toContain(
        'edit_collection_layout'
      );
      expect(names({ capabilities, collectionSchemaRequest: true }, state)).not.toContain('edit_collection_layout');
      expect(names({ capabilities, widened: target(state, about(state).grid) }, state)).not.toContain('edit_collection_layout');
      // Neither the words nor the section: a small run keeps its window for pages.
      expect(names({ capabilities }, state)).not.toContain('define_collection');
    }
  );

  it('counts a section as listing items only when it shows some of its own or a collection’s', () => {
    const state = plain();
    const { grid, intro, page } = about(state);
    expect(selectionHasList(state, target(state, grid))).toBe(true);
    expect(selectionHasList(state, target(state, intro))).toBe(false);
    expect(selectionHasList(state, target(state, 'n_gone'))).toBe(false);
    expect(selectionHasList(state, null)).toBe(false);
    // A list emptied by the author lists nothing, even with the component's own defaults behind it.
    const emptied = structuredClone(state);
    (emptied.pages[page.id].nodes[grid] as InstanceNode).props.people = [];
    expect(selectionHasList(emptied, target(emptied, grid))).toBe(false);
    expect(names({ widened: target(emptied, grid) }, emptied)).not.toContain('define_collection');
    // One with no list of its own shows the component's default people.
    const defaults = structuredClone(state);
    delete (defaults.pages[page.id].nodes[grid] as InstanceNode).props.people;
    expect(selectionHasList(defaults, target(defaults, grid))).toBe(true);
    // An emptied list already shown from a collection lists that collection's entries.
    const connected = structuredClone(emptied);
    (connected.pages[page.id].nodes[grid] as InstanceNode).listSources = {
      people: { query: { collectionId: 'team' }, fields: [] }
    } as unknown as InstanceNode['listSources'];
    expect(selectionHasList(connected, target(connected, grid))).toBe(true);
    // A feed (posts filling a section by themselves) is no list of items to move, whatever rows it stored.
    const fed = structuredClone(state);
    fed.components['foundation.team.grid'].properties.people = {
      ...fed.components['foundation.team.grid'].properties.people,
      feed: 'entries'
    } as never;
    expect(selectionHasList(fed, target(fed, grid))).toBe(false);
  });

  it('never offers them to a run limited to the selection or one page', () => {
    const state = plain();
    const { grid, page } = about(state);
    for (const opts of [{ selection: target(state, grid) }, { page: { route: page.route } }]) {
      const offered = names(
        { ...opts, collectionEntriesRequest: true, collectionSchemaRequest: true, collectionLayoutRequest: true },
        state
      );
      for (const name of ['define_collection', 'connect_collection_list', 'upsert_collection_entry'])
        expect(offered, `${Object.keys(opts)[0]} ${name}`).not.toContain(name);
    }
  });
});
