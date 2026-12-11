/**
 * A small model's whole-site run starts lean (#5496): its collections come in three groups (entries, shape, layouts), and
 * the site's brand, search settings and page management in three more, each only once the run opens it. A larger model's
 * run keeps every one of them from its first step.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { toolsForRun } from '@agent/tools';
import { systemPrompt } from '@agent/orchestrator-prompts';
import { DOMAIN_GROUPS, GROUP_TOOLS, SCHEMA_GROUPS, TOOL_GROUPS, groupHint, requestToolsTool, offeredGroups } from '@agent/tool-groups';

type Opts = Partial<Parameters<typeof toolsForRun>[0]>;

/** The business starter with a blog of one post. */
function blog(): ProjectState {
  const s = structuredClone(createStarterState('business', 'Riverside Studio', false));
  return applyOperations(s, [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'News', termId: 'news' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2027-03-02',
      draft: false,
      terms: { categories: ['news'] },
      body: ['Twenty makers.']
    }
  ] as EditOperation[]).state;
}
const blank = (): ProjectState => structuredClone(createStarterState('business', 'Riverside Studio', false));

const SMALL = [
  ['a grammar-constrained model', { toolCalling: 'constrained-json' as const, contextWindowTokens: 8000 }],
  ['a small native model', { toolCalling: 'native' as const, contextWindowTokens: 64_000 }]
] as const;
const LARGE = { toolCalling: 'native' as const, contextWindowTokens: 400_000 };

const run = (capabilities: Opts['capabilities'], opts: Opts = {}, state = blog()) =>
  toolsForRun({ state, selection: null, capabilities: capabilities!, codeEnabled: false, definitionOps: false, ...opts });
const names = (capabilities: Opts['capabilities'], opts: Opts = {}, state = blog()) =>
  run(capabilities, opts, state).tools.map((t) => t.name);

const BRAND = ['update_site_brand'];
const SEO = ['update_site_seo', 'update_page_seo', 'update_archive_seo', 'audit_seo', 'manage_redirects'];
const PAGES = ['manage_pages', 'delete_page'];
const ENTRIES = [
  'list_collection_entries',
  'read_collection_entry',
  'upsert_collection_entry',
  'reorder_collection_entries',
  'read_site_authors',
  'update_site_authors'
];
const SCHEMA = ['define_collection', 'connect_collection_list', 'update_collection_term'];
const LAYOUTS = ['read_layout', 'edit_collection_layout'];
const DEFERRED = [...BRAND, ...SEO, ...PAGES, ...ENTRIES, ...SCHEMA, ...LAYOUTS];

describe('the groups a small model’s whole-site run opens (#5496)', () => {
  it('replaces the one collections group with three, and adds brand, seo and page_manage as domains', () => {
    expect(TOOL_GROUPS).not.toContain('collections' as never);
    for (const g of ['collection_entries', 'collection_schema', 'collection_layouts', 'brand', 'seo', 'page_manage'] as const) {
      expect(TOOL_GROUPS, g).toContain(g);
      expect(DOMAIN_GROUPS.has(g), g).toBe(true);
    }
    expect(GROUP_TOOLS.collection_entries).toEqual(ENTRIES);
    expect(GROUP_TOOLS.collection_schema).toEqual(SCHEMA);
    expect(GROUP_TOOLS.collection_layouts).toEqual(LAYOUTS);
    expect(GROUP_TOOLS.brand).toEqual(BRAND);
    expect([...GROUP_TOOLS.seo].sort()).toEqual([...SEO].sort());
    expect([...GROUP_TOOLS.page_manage].sort()).toEqual([...PAGES].sort());
    // The collection groups change the schemas of tools a run may have (open or closed collection IDs).
    for (const g of ['collection_entries', 'collection_schema', 'collection_layouts'] as const) expect(SCHEMA_GROUPS.has(g), g).toBe(true);
    // request_tools offers them by name, and reads them back.
    const tool = requestToolsTool(['collection_entries', 'brand', 'seo', 'page_manage'], true);
    expect(offeredGroups(tool)).toEqual(['collection_entries', 'brand', 'seo', 'page_manage']);
  });

  it.each(SMALL)('starts %s on a site with a blog with none of the deferred tools', (_, capabilities) => {
    const first = names(capabilities);
    for (const name of DEFERRED) expect(first, name).not.toContain(name);
    // The page tool stays in its core.
    expect(first).toContain('upsert_page_with_sections');
    expect(run(capabilities).mode).toBe('site');
  });

  it.each(SMALL)('opens each group alone for %s with exactly its own tools, beside the first step’s', (_, capabilities) => {
    const first = names(capabilities);
    // No tool twice, on the first step or once any group opens.
    expect(new Set(first).size).toBe(first.length);
    for (const [opts, own] of [
      [{ brandRequest: true }, BRAND],
      [{ seoRequest: true }, SEO],
      [{ pageManageRequest: true }, PAGES],
      [{ collectionEntriesRequest: true }, ENTRIES],
      [{ collectionSchemaRequest: true }, SCHEMA],
      [{ collectionLayoutRequest: true }, LAYOUTS]
    ] as Array<[Opts, string[]]>) {
      const opened = names(capabilities, opts);
      expect(new Set(opened).size, JSON.stringify(opts)).toBe(opened.length);
      expect([...opened].sort(), JSON.stringify(opts)).toEqual([...first, ...own].sort());
    }
  });

  it.each(SMALL)('changes nothing in %s’s page run or question but what a page run may connect', (_, capabilities) => {
    const state = blog();
    const home = state.pages[state.site.homePageId];
    const all: Opts = {
      brandRequest: true,
      seoRequest: true,
      pageManageRequest: true,
      collectionEntriesRequest: true,
      collectionLayoutRequest: true
    };
    for (const scope of [{ page: { route: home.route } }, { ask: true }] as Opts[]) {
      const plain = JSON.stringify(run(capabilities, scope, state).tools);
      expect(JSON.stringify(run(capabilities, { ...scope, ...all }, state).tools), JSON.stringify(scope)).toBe(plain);
    }
    expect(JSON.stringify(run(capabilities, { ask: true, collectionSchemaRequest: true }, state).tools)).toBe(
      JSON.stringify(run(capabilities, { ask: true }, state).tools)
    );
  });

  it.each(SMALL)('names only the collections the site has until %s can make one', (_, capabilities) => {
    const ids = (opts: Opts, tool: string) =>
      (
        run(capabilities, opts).tools.find((t) => t.name === tool)?.parameters.properties as
          { collectionId?: { enum?: string[] } } | undefined
      )?.collectionId?.enum;
    const props = (opts: Opts, tool: string) =>
      run(capabilities, opts).tools.find((t) => t.name === tool)?.parameters.properties as Record<string, unknown> | undefined;
    const owner = (opts: Opts) =>
      (props(opts, 'edit_collection_layout') as { owner?: { properties?: { id?: { enum?: string[] } } } } | undefined)?.owner?.properties
        ?.id;
    // Entries alone name the blog, as one it holds; so do its reads and its layouts.
    for (const tool of ['upsert_collection_entry', 'list_collection_entries', 'reorder_collection_entries'])
      expect(ids({ collectionEntriesRequest: true }, tool), tool).toEqual(['posts']);
    expect(owner({ collectionLayoutRequest: true })?.enum).toEqual(['posts']);
    // Beside define_collection they may name the one it makes.
    const both: Opts = { collectionEntriesRequest: true, collectionSchemaRequest: true, collectionLayoutRequest: true };
    for (const tool of ['upsert_collection_entry', 'list_collection_entries', 'reorder_collection_entries', 'update_collection_term']) {
      expect(props(both, tool)?.collectionId, tool).toBeDefined();
      expect(ids(both, tool), tool).toBeUndefined();
    }
    expect(owner(both)).toBeDefined();
    expect(owner(both)?.enum).toBeUndefined();
  });

  it.each(SMALL)('offers %s no entry or layout tool on a site with no collection until it may make one', (_, capabilities) => {
    const state = blank();
    for (const opts of [{ collectionEntriesRequest: true }, { collectionLayoutRequest: true }] as Opts[])
      for (const name of [...ENTRIES, ...LAYOUTS]) expect(names(capabilities, opts, state), name).not.toContain(name);
    // With the shape open, they name the collection it makes.
    const made = names(
      capabilities,
      { collectionSchemaRequest: true, collectionEntriesRequest: true, collectionLayoutRequest: true },
      state
    );
    expect(made).toEqual(expect.arrayContaining(['define_collection', 'upsert_collection_entry', 'edit_collection_layout']));
    // update_archive_seo waits for a collection to describe.
    expect(names(capabilities, { seoRequest: true }, state)).not.toContain('update_archive_seo');
  });

  it('keeps a larger model’s whole-site run as it was: every one of them from its first step', () => {
    const first = names(LARGE);
    for (const name of [
      ...BRAND,
      'update_site_seo',
      'update_page_seo',
      'update_archive_seo',
      'audit_seo',
      ...ENTRIES,
      ...SCHEMA,
      ...LAYOUTS
    ])
      expect(first, name).toContain(name);
    // It deletes, copies and arranges pages and redirects with operations, as before.
    for (const name of [...PAGES, 'manage_redirects']) expect(first, name).not.toContain(name);
    expect(names(LARGE, { brandRequest: true, seoRequest: true, pageManageRequest: true })).toEqual(first);
  });

  it.each(SMALL)('keeps %s’s page run’s own search settings, and lists only once it may connect one', (_, capabilities) => {
    const state = blog();
    const home = state.pages[state.site.homePageId];
    const page = names(capabilities, { page: { route: home.route } }, state);
    expect(page).toContain('update_page_seo');
    expect(page).not.toContain('connect_collection_list');
    expect(names(capabilities, { page: { route: home.route }, collectionSchemaRequest: true }, state)).toContain('connect_collection_list');
  });

  it.each(SMALL)('tells %s only of the tools its groups have brought, each group on its own', (_, capabilities) => {
    const constrained = capabilities.toolCalling === 'constrained-json';
    const CLOSED = ['collection_entries', 'collection_schema', 'collection_layouts', 'brand', 'seo', 'page_manage'] as const;
    /** The prompt with `opts` open, and the menu the orchestrator appends of the groups still closed (`menu`). */
    const prompt = (opts: Opts, state = blog(), menu: readonly (typeof CLOSED)[number][] = CLOSED) => {
      const r = run(capabilities, opts, state);
      return systemPrompt(state, { ...r, tools: [...r.tools, requestToolsTool(menu, true)] }, 'the cloud', constrained);
    };
    // Each group's own instructions, by the words only it brings.
    const said = {
      seo: ['update_site_seo the site', 'update_page_seo sets'],
      pages: ['delete_page deletes a page', 'manage_pages'],
      redirects: ['manage_redirects'],
      ...(constrained ? {} : { brand: ['update_site_brand sets'] })
    } as Record<string, string[]>;
    const tells = (text: string) => Object.keys(said).filter((k) => said[k].every((w) => text.includes(w)));
    const none = (text: string) => Object.keys(said).filter((k) => said[k].some((w) => text.includes(w)));
    expect(none(prompt({}))).toEqual([]);
    expect(prompt({})).not.toContain('update_collection_term');
    expect(tells(prompt({ seoRequest: true })).sort()).toEqual(['redirects', 'seo']);
    expect(none(prompt({ seoRequest: true })).sort()).toEqual(['redirects', 'seo']);
    expect(tells(prompt({ pageManageRequest: true }))).toEqual(['pages']);
    expect(none(prompt({ pageManageRequest: true }))).toEqual(['pages']);
    if (!constrained) {
      expect(tells(prompt({ brandRequest: true }))).toEqual(['brand']);
      expect(none(prompt({ brandRequest: true }))).toEqual(['brand']);
    }
    // Entries alone: reordering, never the term tool their group does not bring; with the shape too, both.
    const entries = prompt({ collectionEntriesRequest: true });
    expect(entries).toContain('reorder_collection_entries puts entries first');
    expect(entries).not.toContain('update_collection_term');
    expect(prompt({ collectionEntriesRequest: true, collectionSchemaRequest: true })).toContain(
      'update_collection_term renames or removes a category'
    );
    // The shape alone: where its entries' tools come from, while the menu offers them.
    expect(prompt({ collectionSchemaRequest: true }, blank())).toContain('request_tools collection_entries');
    expect(prompt({ collectionSchemaRequest: true }, blank(), ['brand'])).not.toContain('request_tools collection_entries');
    expect(prompt({ collectionSchemaRequest: true, collectionEntriesRequest: true }, blank())).not.toContain(
      'request_tools collection_entries'
    );
  });

  it('tells a call to a tool the step was not sent which group on its menu brings it', () => {
    const menu = requestToolsTool(['seo', 'brand'], true);
    expect(groupHint([menu], 'manage_redirects')).toContain('request_tools (groups: "seo")');
    expect(groupHint([menu], 'update_site_brand')).toContain('"brand"');
    // Not on the menu, or no group brings it: nothing to add.
    expect(groupHint([menu], 'delete_page')).toBe('');
    expect(groupHint([], 'manage_redirects')).toBe('');
    expect(groupHint([menu], 'apply_operations')).toBe('');
  });
});
