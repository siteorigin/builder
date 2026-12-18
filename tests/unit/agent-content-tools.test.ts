/**
 * Site-wide search and replace for the assistant (#1948): search_site_content finds words anywhere in the site with
 * where each match is, a page at a time, and replace_site_text changes them in one batch kept to what the run may change.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InstanceNode, ProjectState, RichText } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { installComponent, makeInstance } from '@engine/install';
import { collectionGrantRefusal } from '@shared/collection-grant';
import { checkAuthority, type Authority } from '@agent/scope';
import { asksToFindText, executeTool, toolsForRun, type ToolHost } from '@agent/tools';
import { MAX_RESULT_CHARS } from '@agent/result';
import { MAX_REPLACE_MATCHES } from '@agent/content-tools';
import { selectionTarget } from '@agent/selection';
import { contentSearch, findContent, planReplace } from '@shared/find-content';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const NAME = 'Test Studio';

/** The business starter, with a table on the home page that names the studio in a cell, and a post that names it too. */
function project(): { state: ProjectState; table: { nodeId: string; prop: string; rowId: string; columnId: string } } {
  let s = structuredClone(createStarterState('business', NAME, false));
  const home = s.pages[s.site.homePageId];
  const table = makeInstance(s.components[installComponent(s, 'data.table')]);
  home.nodes[table.id] = table;
  home.rootIds.push(table.id);
  const def = s.components[(table as InstanceNode).definitionId];
  const prop = Object.keys(def.properties).find((k) => def.properties[k].type === 'table')!;
  const value = ((table as InstanceNode).props[prop] ?? def.properties[prop].default) as {
    rows: Array<{ id: string }>;
    columns: Array<{ id: string }>;
  };
  const rowId = value.rows.at(-1)!.id;
  const columnId = value.columns[0].id;
  const body: RichText = [
    {
      type: 'p',
      spans: [
        { text: 'Visit ' },
        { text: NAME, strong: true },
        { text: ' or ' },
        { text: 'call us', link: { type: 'url', target: 'https://teststudio.example/' } },
        { text: '.' }
      ]
    }
  ];
  s = applyOperations(s, [
    {
      type: 'instance.editTable',
      owner: { kind: 'page', id: home.id },
      nodeId: table.id,
      prop,
      action: 'setCell',
      rowId,
      columnId,
      value: [{ text: `Ask ${NAME} first` }]
    },
    { type: 'collection.create', collectionId: 'posts', name: 'Posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_news',
      title: `${NAME} news`,
      authors: [{ credit: `${NAME} staff` }],
      excerpt: `${NAME} and ${NAME} again.`,
      body
    }
  ] as EditOperation[]).state;
  return { state: s, table: { nodeId: table.id, prop, rowId, columnId } };
}

/** A tool host over a real project session, limited to `authority` as the orchestrator limits a run. */
async function hostFor(
  state: ProjectState,
  authority: Authority = { kind: 'site' },
  delegated = false
): Promise<{ session: ProjectSession; host: ToolHost; applied: EditOperation[][] }> {
  const dir = mkdtempSync(join(tmpdir(), 'so-content-tools-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, state);
  const applied: EditOperation[][] = [];
  const host: ToolHost = {
    state: () => session.state,
    revision: () => session.revision,
    diagnostics: () => [],
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => 'Yes',
    ...(delegated ? { delegated: () => true } : {}),
    outsideReach: (ops) => checkAuthority(session.state, ops, authority),
    apply: async (operations, expectedRevision, label, key, grants) => {
      applied.push(operations);
      const refused = checkAuthority(session.state, operations, authority, grants);
      if (refused) return { ok: false, revision: session.revision, error: { code: 'SCOPE_MISMATCH', message: refused, recoverable: true } };
      return session.apply(
        { operations, expectedRevision },
        {
          label,
          source: 'ai',
          idempotencyKey: key,
          ...(grants?.collectionWrite ? { collectionWrite: grants.collectionWrite } : {}),
          ...(grants?.authorWrite ? { authorWrite: grants.authorWrite } : {})
        }
      );
    }
  };
  return { session, host, applied };
}

const call = async (host: ToolHost, name: string, args: unknown) => {
  const out = await executeTool(name, JSON.stringify(args), host, `call_${name}`);
  return out.content as Record<string, any>;
};

describe('whole-word matching', () => {
  const words = (q: string, t: string, wholeWord = true) => [...contentSearch(q, { wholeWord })!(t)].map(([a, b]) => t.slice(a, b));

  it('finds a word on its own, never inside a longer one, accents and all', () => {
    expect(words('art', 'Art party, art-deco and artisans')).toEqual(['Art', 'art']);
    expect(words('art', 'Art party, art-deco and artisans', false)).toHaveLength(4);
    expect(words('café', 'Café cafés café.')).toEqual(['Café', 'café']);
    expect(words('cafe', 'Café cafés cafe\u0301.')).toEqual(['Café', 'cafe\u0301']);
  });

  it('holds only an edge that is a letter or digit: a brand ending in a symbol, and phone numbers', () => {
    expect(words('C++', 'C++ and C++11 but not ObjC++')).toEqual(['C++', 'C++']);
    expect(words('555 0134', 'Call 555 0134 or 5550134 or 555 01345')).toEqual(['555 0134']);
  });
});

describe('planReplace counts the matches it changes', () => {
  it('counts each changed match, and none that already reads as the replacement', () => {
    const { state } = project();
    const all = findContent(state, NAME);
    const plan = planReplace(state, all, 'North Studio');
    expect(plan.error).toBeUndefined();
    expect(plan.replaced).toHaveLength(all.filter((m) => !m.blocked).length);
    const same = planReplace(state, all, NAME);
    expect(same.operations).toEqual([]);
    expect(same.replaced).toEqual([]);
  });
});

describe('search_site_content', () => {
  it('lists every match with where it is, a page at a time: settings, the header, a table cell and an entry', async () => {
    const { state, table } = project();
    const { host } = await hostFor(state);
    const first = await call(host, 'search_site_content', { query: NAME, limit: 5 });
    expect(first.ok).toBe(true);
    const total = findContent(state, NAME).length;
    expect(first.total).toBe(total);
    expect(first.hits).toHaveLength(5);
    expect(first.nextOffset).toBe(5);
    const rest = await call(host, 'search_site_content', { query: NAME, offset: 5, limit: 40 });
    expect(rest.nextOffset).toBeNull();
    const hits = [...first.hits, ...rest.hits];
    expect(hits).toHaveLength(total);
    expect(new Set(hits.map((h) => h.id)).size).toBe(total);
    expect(hits.find((h) => h.label === 'Site name' && h.setting)).toMatchObject({ setting: { kind: 'site', field: 'name' }, match: NAME });
    expect(hits.find((h) => h.owner?.kind === 'shell' && h.owner.id === 'header')).toMatchObject({
      nodeId: expect.any(String),
      match: NAME
    });
    // A cell of a table the page summary would cut short, by its row and column.
    expect(hits.find((h) => h.rowId)).toMatchObject({
      owner: { kind: 'page', id: state.site.homePageId },
      nodeId: table.nodeId,
      prop: table.prop,
      rowId: table.rowId,
      columnId: table.columnId,
      before: 'Ask ',
      after: ' first'
    });
    expect(hits.filter((h) => h.entry).map((h) => h.entry)).toEqual([
      { collectionId: 'posts', entryId: 'en_news', field: 'title' },
      { collectionId: 'posts', entryId: 'en_news', field: 'author' },
      { collectionId: 'posts', entryId: 'en_news', field: 'excerpt' },
      { collectionId: 'posts', entryId: 'en_news', field: 'excerpt' },
      { collectionId: 'posts', entryId: 'en_news', field: 'body' }
    ]);
    // Home shows the site's default description, edited in Site details (#2160); About has a search description of its own.
    expect(hits.find((h) => h.label === 'Default search description' && h.setting)).toMatchObject({
      setting: { kind: 'site', field: 'description' }
    });
    const about = state.site.pageOrder.find((id) => state.pages[id].route === '/about/');
    expect(hits.find((h) => h.label === 'Search description' && h.setting?.kind === 'page')).toMatchObject({
      setting: { kind: 'page', pageId: about, field: 'description' }
    });
  });

  it('keeps a page of long matches inside one result, going on from the last it returned', async () => {
    let { state } = project();
    const long = `${'\\'.repeat(60)} ${NAME} ${'\\'.repeat(120)}`;
    state = applyOperations(
      state,
      Array.from({ length: 45 }, (_, i) => ({
        type: 'entry.create',
        collectionId: 'posts',
        entryId: `en_long${i}`,
        title: `${'Long title '.repeat(15)}${i}`,
        excerpt: long
      })) as EditOperation[]
    ).state;
    const { host } = await hostFor(state);
    const out = await call(host, 'search_site_content', { query: NAME, limit: 40 });
    expect(JSON.stringify(out).length).toBeLessThan(MAX_RESULT_CHARS);
    expect(out.hits.length).toBeLessThan(40);
    expect(out.nextOffset).toBe(out.hits.length);
    const next = await call(host, 'search_site_content', { query: NAME, offset: out.nextOffset, limit: 1 });
    expect(next.hits[0].id).toBe(findContent(state, NAME)[out.hits.length].id);
  });

  it('matches case and whole words only when asked', async () => {
    const { state } = project();
    const { host } = await hostFor(state);
    expect((await call(host, 'search_site_content', { query: 'test studio' })).total).toBeGreaterThan(0);
    expect((await call(host, 'search_site_content', { query: 'test studio', matchCase: true })).total).toBe(0);
    expect((await call(host, 'search_site_content', { query: 'Stud' })).total).toBeGreaterThan(0);
    expect((await call(host, 'search_site_content', { query: 'Stud', wholeWord: true })).total).toBe(0);
  });
});

describe('replace_site_text', () => {
  it('replaces every match across the site in one undoable batch, keeping formatting and links, and says where', async () => {
    const { state, table } = project();
    const { session, host, applied } = await hostFor(state);
    const before = session.revision;
    const total = findContent(state, NAME).length;
    const out = await call(host, 'replace_site_text', { query: NAME, replacement: 'North Studio', expectedRevision: before });
    expect(out.ok, JSON.stringify(out).slice(0, 400)).toBe(true);
    expect(applied).toHaveLength(1);
    expect(session.revision).toBe(before + 1);
    expect(out.replaced).toBe(total);
    // Two matches in the excerpt are one changed field.
    expect(out.fieldsChanged).toBeLessThan(total);
    expect(out.notReplaced).toBe(0);
    expect(out.changed.find((c: { entry?: { field: string } }) => c.entry?.field === 'excerpt')).toMatchObject({
      entry: { collectionId: 'posts', entryId: 'en_news', field: 'excerpt' },
      after: 'North Studio and North Studio again.'
    });
    expect(out.changed.length).toBe(out.fieldsChanged);
    expect(findContent(session.state, NAME)).toEqual([]);
    const s = session.state;
    expect(s.site.name).toBe('North Studio');
    const cell = (s.pages[s.site.homePageId].nodes[table.nodeId] as InstanceNode).props[table.prop] as {
      cells: Record<string, Record<string, unknown>>;
    };
    expect(JSON.stringify(cell)).toContain('Ask North Studio first');
    // The post's words change with their bold, and its link stays where it was.
    const entry = s.collections.posts.entries.en_news;
    expect(entry.title).toBe('North Studio news');
    expect(entry.authors).toEqual([{ credit: 'North Studio staff' }]);
    expect(entry.excerpt).toBe('North Studio and North Studio again.');
    expect(entry.body).toEqual([
      {
        type: 'p',
        spans: [
          { text: 'Visit ' },
          { text: 'North Studio', strong: true },
          { text: ' or ' },
          { text: 'call us', link: { type: 'url', target: 'https://teststudio.example/' } },
          { text: '.' }
        ]
      }
    ]);
    // One step back puts everything back.
    await session.undo();
    expect(findContent(session.state, NAME)).toHaveLength(total);
    expect(session.state.collections.posts.entries.en_news.title).toBe(`${NAME} news`);
  });

  it('changes link destinations only when asked', async () => {
    const { state } = project();
    const { session, host } = await hostFor(state);
    const kept = await call(host, 'replace_site_text', { query: 'teststudio.example', replacement: 'north.example' });
    expect(kept.replaced).toBe(0);
    expect(kept.notReplaced).toBeGreaterThan(0);
    expect(kept.notReplacedExamples[0].reason).toMatch(/includeLinks/);
    const moved = await call(host, 'replace_site_text', { query: 'teststudio.example', replacement: 'north.example', includeLinks: true });
    expect(moved.replaced).toBeGreaterThan(0);
    expect(JSON.stringify(session.state.collections.posts.entries.en_news.body)).toContain('https://north.example/');
  });

  it('names the row and cell of a match in an entry’s list, and changes that cell alone (#6407)', async () => {
    const card = [
      { id: 'i_mail', value: 'Email us', link: { type: 'url', target: 'https://harbour.example/' } },
      { id: 'i_call', value: '(555) 010-0142', link: { type: 'tel', target: '+15550100142' } }
    ];
    const fields = {
      card: { type: 'list', label: 'Card', fields: { value: { type: 'string', label: 'Value' }, link: { type: 'link', label: 'Link' } } }
    };
    const state = applyOperations(project().state, [
      { type: 'collection.create', collectionId: 'services', name: 'Services', fields },
      { type: 'entry.create', collectionId: 'services', entryId: 'en_leaks', title: 'Leaks', values: { card } }
    ] as unknown as EditOperation[]).state;
    const { session, host } = await hostFor(state);
    const found = await call(host, 'search_site_content', { query: '+15550100142' });
    expect(found.hits).toMatchObject([
      { kind: 'link', entry: { entryId: 'en_leaks', field: 'value', valueName: 'card', row: { id: 'i_call', cell: 'link' } } }
    ]);
    await call(host, 'replace_site_text', { query: '+15550100142', replacement: '+15550100199', includeLinks: true });
    expect(session.state.collections.services.entries.en_leaks.values.card).toEqual([
      card[0],
      { ...card[1], link: { type: 'tel', target: '+15550100199' } }
    ]);
  });

  it('keeps a page-limited run to its page: the header, other pages, the site and entries are left with why', async () => {
    const { state, table } = project();
    const pageId = state.site.homePageId;
    const { session, host, applied } = await hostFor(state, { kind: 'page', pageId, label: 'the Home page' });
    // Removing the words: the site's name could not go without one, but that match is not this page's to change.
    const out = await call(host, 'replace_site_text', { query: NAME, replacement: '' });
    expect(out.ok, JSON.stringify(out).slice(0, 400)).toBe(true);
    expect(applied).toHaveLength(1);
    const s = session.state;
    // The page's own text, table cell and search description changed; nothing else did.
    expect(findContent(s, NAME).filter((m) => m.field.owner.kind === 'page' && m.field.owner.id === pageId)).toEqual([]);
    const cell = JSON.stringify((s.pages[pageId].nodes[table.nodeId] as InstanceNode).props[table.prop]);
    expect(cell).toMatch(/Ask\s+first/);
    expect(cell).not.toContain(NAME);
    expect(out.notReplacedExamples.length).toBeGreaterThan(0);
    expect(out.notReplacedExamples).toContainEqual(
      expect.objectContaining({
        setting: { kind: 'site', field: 'name' },
        reason: expect.stringMatching(/^Outside what this request may change: /)
      })
    );
    expect(out.notReplacedExamples).toContainEqual(expect.objectContaining({ owner: { kind: 'shell', id: 'header' } }));
    expect(s.site.name).toBe(NAME);
    expect(s.collections.posts.entries.en_news.title).toBe(`${NAME} news`);
    const left = findContent(s, NAME);
    expect(out.notReplaced).toBe(left.length);
    expect(out.notReplacedExamples.every((x: { reason: string }) => /Outside what this request may change/.test(x.reason))).toBe(true);
    expect(out.replaced).toBe(findContent(state, NAME).length - left.length);
  });

  it('names a Published by match as the site’s, and leaves it to a run that may change the site (#2172)', async () => {
    const { state } = project();
    const s0 = applyOperations(state, [
      { type: 'site.update', identity: { kind: 'LocalBusiness', email: 'hello@teststudio.example', openingHours: ['Mo-Fr 09:00-17:00'] } }
    ]).state;
    const pageId = s0.site.homePageId;
    const page = await hostFor(s0, { kind: 'page', pageId, label: 'the Home page' });
    const kept = await call(page.host, 'replace_site_text', { query: 'teststudio.example', replacement: 'north.example' });
    expect(kept.notReplacedExamples).toContainEqual(
      expect.objectContaining({
        setting: { kind: 'identity', field: 'email' },
        reason: expect.stringMatching(/^Outside what this request may change: /)
      })
    );
    expect(page.session.state.site.identity?.email).toBe('hello@teststudio.example');
    const site = await hostFor(s0);
    const hit = (await call(site.host, 'search_site_content', { query: '17:00' })).hits;
    expect(hit).toEqual([
      expect.objectContaining({
        where: 'Site details',
        section: 'Published by',
        label: 'Opening hours',
        setting: { kind: 'identity', field: 'openingHours' }
      })
    ]);
    const out = await call(site.host, 'replace_site_text', { query: '17:00', replacement: '18:00' });
    expect(out.replaced).toBe(1);
    expect(site.session.state.site.identity?.openingHours).toEqual(['Mo-Fr 09:00-18:00']);
  });

  it('keeps a selection-limited run to the selected section', async () => {
    const { state } = project();
    const pageId = state.site.homePageId;
    const section = findContent(state, NAME).find((m) => m.field.owner.kind === 'page' && m.field.owner.id === pageId && m.field.source)!
      .field.nodeId;
    const { session, host } = await hostFor(state, {
      kind: 'selection',
      owner: { kind: 'page', id: pageId },
      nodeId: section,
      label: 'the selected section'
    });
    const out = await call(host, 'replace_site_text', { query: NAME, replacement: 'North Studio' });
    expect(out.ok, JSON.stringify(out).slice(0, 400)).toBe(true);
    expect(out.replaced).toBe(1);
    expect(findContent(session.state, NAME).some((m) => m.field.nodeId === section)).toBe(false);
    expect(findContent(session.state, NAME)).toHaveLength(findContent(state, NAME).length - 1);
  });

  it('replaces only the chosen matches, and refuses ids it does not know', async () => {
    const { state } = project();
    const { session, host } = await hostFor(state);
    const search = await call(host, 'search_site_content', { query: NAME, limit: 40 });
    const title = search.hits.find((h: { entry?: { field: string } }) => h.entry?.field === 'title');
    // Ids name places at the search's revision, so they come with it.
    const bare = await executeTool(
      'replace_site_text',
      JSON.stringify({ query: NAME, replacement: 'North Studio', matchIds: [title.id] }),
      host,
      'c0'
    );
    expect((bare.content as { error?: { code: string } }).error?.code).toBe('INVALID_ARGUMENT');
    const out = await call(host, 'replace_site_text', {
      query: NAME,
      replacement: 'North Studio',
      matchIds: [title.id],
      expectedRevision: session.revision
    });
    expect(out.replaced).toBe(1);
    expect(session.state.collections.posts.entries.en_news.title).toBe('North Studio news');
    expect(session.state.site.name).toBe(NAME);
    const bad = await executeTool(
      'replace_site_text',
      JSON.stringify({ query: NAME, replacement: 'X', matchIds: ['nope'], expectedRevision: session.revision }),
      host,
      'c2'
    );
    expect(bad.ok).toBe(false);
    expect((bad.content as { error: { code: string } }).error.code).toBe('INVALID_ARGUMENT');
  });

  it('names the matches that already read as the replacement', async () => {
    const { state } = project();
    const { session, host, applied } = await hostFor(state);
    const out = await call(host, 'replace_site_text', { query: 'test studio', replacement: NAME });
    expect(out).toMatchObject({
      ok: true,
      replaced: 0,
      total: findContent(state, NAME).length,
      notReplaced: findContent(state, NAME).length
    });
    expect(out.notReplacedExamples[0].reason).toBe('Already reads as the replacement.');
    expect(applied).toHaveLength(0);
    expect(session.state).toEqual(state);
  });

  it('refuses a word that matches more often than one replacement changes', async () => {
    let { state } = project();
    state = applyOperations(state, [
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_many',
        title: 'Many',
        body: [{ type: 'p', spans: [{ text: 'zq '.repeat(MAX_REPLACE_MATCHES + 1) }] }]
      }
    ] as EditOperation[]).state;
    const { host, applied } = await hostFor(state);
    expect(findContent(state, 'zq')).toHaveLength(MAX_REPLACE_MATCHES + 1);
    const out = await executeTool('replace_site_text', JSON.stringify({ query: 'zq', replacement: 'q' }), host, 'c1');
    expect((out.content as { error: { code: string; message: string } }).error).toMatchObject({
      code: 'INVALID_ARGUMENT',
      message: expect.stringContaining(`${MAX_REPLACE_MATCHES + 1} times`)
    });
    expect(applied).toHaveLength(0);
    // Counted within what the run may change: a page run is not held up by the post's matches.
    const page = await hostFor(state, { kind: 'page', pageId: state.site.homePageId, label: 'the Home page' });
    const scoped = await call(page.host, 'replace_site_text', { query: 'zq', replacement: 'q' });
    expect(scoped).toMatchObject({ ok: true, replaced: 0, notReplaced: MAX_REPLACE_MATCHES + 1 });
  });

  it('never applies a reviewed replacement to a newer revision', async () => {
    const { state } = project();
    const { session, host } = await hostFor(state);
    const original = structuredClone(session.state);
    host.reviewReplacement = async (detail) => {
      expect(detail).toContain(NAME);
      expect(detail).toContain('North');
      const newer = await host.apply([{ type: 'site.update', name: 'Hand edit' }], session.revision, 'Rename', 'hand');
      expect(newer.ok).toBe(true);
      return true;
    };
    const out = await executeTool('replace_site_text', JSON.stringify({ query: NAME, replacement: 'North' }), host, 'c1');
    expect(out.ok).toBe(false);
    expect(out.content).toMatchObject({ error: { code: 'STALE_REVISION' } });
    expect(session.state).toEqual(applyOperations(original, [{ type: 'site.update', name: 'Hand edit' }]).state);
  });

  it('refuses a stale revision without changing anything', async () => {
    const { state } = project();
    const { session, host, applied } = await hostFor(state);
    const out = await executeTool(
      'replace_site_text',
      JSON.stringify({ query: NAME, replacement: 'North', expectedRevision: session.revision - 1 }),
      host,
      'c1'
    );
    expect(out.ok).toBe(false);
    expect((out.content as { error: { code: string } }).error.code).toBe('STALE_REVISION');
    expect(applied).toHaveLength(0);
  });
});

describe('the replace grant', () => {
  const { state } = project();
  const ops: EditOperation[] = [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_news', title: 'North news' }];

  it('lets through exactly the batch it was given, and nothing added or changed', () => {
    expect(collectionGrantRefusal(ops, { kind: 'textReplace', operations: ops }, state.collections)).toBeNull();
    const appended: EditOperation[] = [...ops, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_news' }];
    expect(collectionGrantRefusal(appended, { kind: 'textReplace', operations: ops }, state.collections)).toMatch(
      /only the edits it planned/
    );
    const altered: EditOperation[] = [{ ...ops[0], title: 'Other' } as EditOperation];
    expect(collectionGrantRefusal(altered, { kind: 'textReplace', operations: ops }, state.collections)).toMatch(
      /only the edits it planned/
    );
  });

  it('never changes an entry’s address or a collection, even in the batch it was given', () => {
    const slug: EditOperation[] = [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_news', slug: 'moved' } as EditOperation];
    expect(collectionGrantRefusal(slug, { kind: 'textReplace', operations: slug }, state.collections)).toMatch(/only an entry's words/);
    const removal: EditOperation[] = [{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_news' }];
    expect(collectionGrantRefusal(removal, { kind: 'textReplace', operations: removal }, state.collections)).toMatch(/never does/);
    const synced = structuredClone(state.collections);
    synced.posts.settings.sourceId = 'src_feed';
    expect(collectionGrantRefusal(ops, { kind: 'textReplace', operations: ops }, synced)).toMatch(/synced from an external source/);
  });
});

describe('which runs are offered the tools', () => {
  const state = project().state;
  const names = (opts: Partial<Parameters<typeof toolsForRun>[0]>, small = false) =>
    toolsForRun({
      state,
      selection: null,
      capabilities: small
        ? { toolCalling: 'constrained-json', contextWindowTokens: 32_000 }
        : { toolCalling: 'native', contextWindowTokens: 400_000 },
      codeEnabled: false,
      definitionOps: false,
      ...opts
    }).tools.map((t) => t.name);

  it('a question searches and never replaces; an edit of the site, a page or a selection that asks for them does both', () => {
    const selection = selectionTarget({
      owner: { kind: 'page', id: state.site.homePageId },
      instancePath: [],
      nodeId: state.pages[state.site.homePageId].rootIds[0]
    });
    for (const small of [false, true]) {
      // Every model's window keeps them for a request that asks to find or replace words.
      const asked = { contentRequest: true };
      expect(names({ ask: true }, small)).toContain('search_site_content');
      expect(names({ ask: true, ...asked }, small)).not.toContain('replace_site_text');
      for (const opts of [{}, { page: { route: '/' } }, { selection }]) {
        expect(names({ ...opts, ...asked }, small)).toEqual(expect.arrayContaining(['search_site_content', 'replace_site_text']));
        expect(names(opts, small)).not.toContain('search_site_content');
      }
    }
  });

  it('knows a request to find or change words wherever they are', () => {
    for (const t of [
      'Where does our old phone number appear?',
      'Rename Acme Widget to Acme Gadget everywhere',
      'Replace “Test Studio” with “North Studio”',
      'Update all mentions of the address',
      'Search for “search description” in the copy',
      'find every page that says spring sale',
      'Change our phone number to 555 0199',
      "We're now called North Studio",
      'update the email address to hi@north.example',
      'Swap ‘Acme’ for ‘North Studio’',
      'Where is ‘Old Name’ used?'
    ])
      expect(asksToFindText(t), t).toBe(true);
    for (const t of [
      'Make the hero heading bigger',
      'Add a better search description to the home page',
      'Fill missing search titles and meta descriptions',
      'Update the search results snippet',
      'Style the search box',
      'Add a pricing section',
      'Change the button color to green',
      'Align the cards across the grid',
      'Move it where the image is'
    ])
      expect(asksToFindText(t), t).toBe(false);
  });
});

describe('the site’s authors (#4332)', () => {
  const ANA = 'au_ana1234';
  let calls = 0;
  /** A call with an ID of its own, as each of a model's calls has. */
  const once = async (host: ToolHost, name: string, args: unknown) =>
    (await executeTool(name, JSON.stringify(args), host, `call_${name}_${++calls}`)).content as Record<string, any>;
  /** The project with Ana Ruiz of Test Studio in the directory, credited on the post beside its own staff credit. */
  function withAuthor(): ProjectState {
    return applyOperations(project().state, [
      { type: 'author.create', authorId: ANA, name: 'Ana Ruiz', role: `${NAME} editor` },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_news', authors: [{ authorId: ANA }, { credit: `${NAME} staff` }] }
    ] as EditOperation[]).state;
  }

  it('search_site_content finds an author’s role in the directory, and replace_site_text changes it there with the byline', async () => {
    const state = withAuthor();
    const { session, host, applied } = await hostFor(state);
    const found = await call(host, 'search_site_content', { query: NAME, limit: 40 });
    expect(found.hits.find((h: { setting?: { kind: string } }) => h.setting?.kind === 'author')).toMatchObject({
      setting: { kind: 'author', authorId: ANA, field: 'role' },
      where: 'Ana Ruiz',
      section: 'Authors',
      label: 'Role'
    });
    const out = await call(host, 'replace_site_text', { query: NAME, replacement: 'North Studio' });
    expect(out.ok, JSON.stringify(out).slice(0, 400)).toBe(true);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toContainEqual({ type: 'author.update', authorId: ANA, role: 'North Studio editor' });
    expect(session.state.authors?.authors[ANA].role).toBe('North Studio editor');
    // The post still credits Ana by ID, first, with its own credit changed in its place.
    expect(session.state.collections.posts.entries.en_news.authors).toEqual([{ authorId: ANA }, { credit: 'North Studio staff' }]);
  });

  it('leaves an author alone for a run limited to a page, and for a live session guest’s request', async () => {
    const state = withAuthor();
    const page = await hostFor(state, { kind: 'page', pageId: state.site.homePageId, label: 'the Home page' });
    const kept = await call(page.host, 'replace_site_text', { query: `${NAME} editor`, replacement: 'Editor' });
    expect(kept.replaced).toBe(0);
    expect(kept.notReplacedExamples[0]).toMatchObject({ setting: { kind: 'author', authorId: ANA, field: 'role' } });
    expect(page.session.state.authors?.authors[ANA].role).toBe(`${NAME} editor`);
    const guest = await hostFor(state, { kind: 'site' }, true);
    const held = await call(guest.host, 'replace_site_text', { query: `${NAME} editor`, replacement: 'Editor' });
    expect(held.replaced).toBe(0);
    expect(held.notReplacedExamples[0].reason).toBe('Only the host can change the site’s authors.');
    expect(guest.applied).toEqual([]);
  });

  it('read_site_authors lists the directory with how many posts credit each author, and update_site_authors adds and changes one', async () => {
    const state = withAuthor();
    const { session, host, applied } = await hostFor(state);
    const listed = await call(host, 'read_site_authors', {});
    expect(listed).toMatchObject({ total: 1, nextOffset: null });
    expect(listed.authors).toEqual([{ authorId: ANA, name: 'Ana Ruiz', slug: 'ana-ruiz', role: `${NAME} editor`, credited: 1 }]);
    const added = await once(host, 'update_site_authors', { name: 'Sam Lee', bio: 'Sam writes about kilns.' });
    expect(added.created).toBe(true);
    const sam = added.author.authorId as string;
    expect(session.state.authors?.authors[sam]).toMatchObject({ name: 'Sam Lee', slug: 'sam-lee', bio: 'Sam writes about kilns.' });
    const renamed = await once(host, 'update_site_authors', { authorId: ANA, name: 'Ana Ortiz', role: '' });
    expect(renamed.updated).toBe(true);
    expect(session.state.authors?.authors[ANA]).toEqual({ id: ANA, name: 'Ana Ortiz', slug: 'ana-ruiz', retired: false });
    expect(applied).toHaveLength(2);
    // A missing author, or a change with nothing in it, changes nothing.
    expect((await once(host, 'update_site_authors', { authorId: 'au_nobody1', name: 'X' })).error.code).toBe('INVALID_ARGUMENT');
    expect((await once(host, 'update_site_authors', { authorId: ANA })).error.code).toBe('INVALID_ARGUMENT');
    expect(applied).toHaveLength(2);
    // A change read from an older revision is refused by the project, not laid over the newer one.
    const revision = session.revision;
    const stale = await once(host, 'update_site_authors', { authorId: ANA, bio: 'Late', expectedRevision: revision - 1 });
    expect(stale.error.code).toBe('STALE_REVISION');
    expect(session.revision).toBe(revision);
    expect(session.state.authors?.authors[ANA].bio).toBeUndefined();
  });

  it('update_site_authors answers the same call sent again with its first receipt, adding no one twice', async () => {
    const { session, host } = await hostFor(withAuthor());
    // Read at this revision: sent again once the project has moved on, the call still gets its receipt.
    const args = JSON.stringify({ name: 'Sam Lee', role: 'Potter', expectedRevision: session.revision });
    const first = (await executeTool('update_site_authors', args, host, 'call_add_sam')).content as Record<string, any>;
    const revision = session.revision;
    const again = (await executeTool('update_site_authors', args, host, 'call_add_sam')).content as Record<string, any>;
    expect(first.created).toBe(true);
    expect(again.error).toBeUndefined();
    expect(again.author?.authorId ?? again.authorId).toBe(first.author.authorId);
    expect(Object.values(session.state.authors!.authors).filter((a) => a.name === 'Sam Lee')).toHaveLength(1);
    expect(session.state.authors!.authors[first.author.authorId].role).toBe('Potter');
    expect(session.revision).toBe(revision);
  });

  it('update_site_authors changes nothing for a live session guest’s request', async () => {
    const { session, host, applied } = await hostFor(withAuthor(), { kind: 'site' }, true);
    const out = await once(host, 'update_site_authors', { authorId: ANA, name: 'Guest’s name' });
    expect(out.error.code).toBe('SCOPE_MISMATCH');
    expect((await once(host, 'update_site_authors', { name: 'Guest’s friend' })).error.code).toBe('SCOPE_MISMATCH');
    expect(applied).toEqual([]);
    expect(Object.keys(session.state.authors!.authors)).toEqual([ANA]);
    expect(session.state.authors?.authors[ANA].name).toBe('Ana Ruiz');
  });

  it('offers the author tools once, beside the posts, a guest’s run only the read, and a site with neither none', () => {
    const names = (state: ProjectState, delegated: boolean) =>
      toolsForRun({
        state,
        selection: null,
        capabilities: { toolCalling: 'native', contextWindowTokens: 400_000 },
        codeEnabled: false,
        definitionOps: false,
        ...(delegated ? { delegated: true } : {})
      }).tools.map((t) => t.name);
    const author = (n: string[]) => n.filter((t) => t === 'read_site_authors' || t === 'update_site_authors');
    expect(author(names(withAuthor(), false))).toEqual(['read_site_authors', 'update_site_authors']);
    expect(author(names(withAuthor(), true))).toEqual(['read_site_authors']);
    // Posts and no authors yet: the run may add the first one.
    const posts = applyOperations(project().state, [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_news', authors: null }
    ] as EditOperation[]).state;
    expect(author(names(posts, false))).toEqual(['read_site_authors', 'update_site_authors']);
    // A brochure site, with no posts to credit and no authors, spends none of the model's window on them.
    expect(author(names(createStarterState('business', 'Quill Harbour', false), false))).toEqual([]);
  });
});
