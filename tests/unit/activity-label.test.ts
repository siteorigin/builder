/**
 * The chat's step list names every tool call in plain words (#1929): never a tool's own name, and never a page, entry,
 * section, component or element by its ID.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, ProjectState, SourceDoc } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { displayName } from '@engine/tree';
import { pagesPrefix } from '@shared/collections';
import { activityLabel, UNKNOWN_TOOL_LABEL, type LabelContext } from '@agent/activity-label';
import { TOOL_ARGS, type ToolName } from '@agent/tools';

const DESIGN = 'proj.price-card-abcde';

/** A site with a blog of two posts, a source and a component whose design a focused run edits. */
function site(): ProjectState {
  const s = applyOperations(createStarterState('business', 'Test Studio', false), [
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2027-03-02',
      draft: false
    }
  ]).state;
  s.sources = { news: { id: 'news', name: 'News feed', adapter: 'rest', collectionId: 'posts' } as unknown as SourceDoc };
  s.components[DESIGN] = {
    id: DESIGN,
    componentId: DESIGN,
    kind: 'managed',
    owner: 'project',
    name: 'Price card',
    properties: { price: { type: 'string', label: 'Price', default: '' } },
    parts: { title: { nodeId: 'n_title', label: 'Plan name' } },
    tree: {
      rootIds: ['n_root'],
      nodes: {
        n_root: { id: 'n_root', kind: 'box', name: 'Card', children: ['n_title'] },
        n_title: { id: 'n_title', kind: 'text', tag: 'h3', name: 'Plan name', text: 'Basic' }
      }
    }
  } as unknown as ComponentDefinition;
  return s;
}

const label = (name: string, args: unknown, ctx: LabelContext) => activityLabel({ name, arguments: JSON.stringify(args) }, ctx);
/** What no label may show: a tool's own snake_case name, or one of the project's IDs. */
const RAW = /\b[a-z]+_[a-z_]+\b|\b(?:pg|en|n|col|img|doc)_[a-z0-9]+\b|proj\.[a-z-]+/;

describe('activity labels', () => {
  it('gives every tool a plain label, with arguments and without', () => {
    const state = site();
    const ctx = { state, definitionId: DESIGN };
    const home = state.site.homePageId;
    const hero = state.pages[home].rootIds[0];
    // Arguments as a model sends them, naming things by their IDs wherever it can.
    const args: Partial<Record<ToolName, unknown>> = {
      read_page: { pageId: home },
      open_page: { page: home },
      open_in_editor: { view: 'entry', target: 'en_spring' },
      list_collection_entries: { collectionId: 'posts' },
      read_collection_entry: { collectionId: 'posts', entryId: 'en_spring' },
      upsert_collection_entry: { collectionId: 'posts', entryId: 'en_spring' },
      inspect_source_sample: { sourceId: 'news' },
      write_source_converter: { sourceId: 'news' },
      update_project_brief: { action: 'add_note', text: 'x' },
      update_project_tasks: { changes: [{ action: 'add', title: 'x' }] },
      edit_definition_node: { nodeId: 'n_title' },
      bind_definition_field: { nodeId: 'n_title', field: 'text', binding: { $prop: 'price' } },
      manage_component_state: { change: { action: 'on_click', nodeId: 'n_root', op: 'toggle' } },
      manage_component_prop: { change: { action: 'set_default', prop: 'price', value: '$9' } },
      style_definition_element: { nodeId: 'n_title', scope: 'base', styles: [] },
      add_definition_variant: { axis: 'tone', option: 'dark', label: 'Dark' },
      insert_definition_node: { parentId: 'n_root', primitive: 'button' },
      remove_definition_node: { nodeId: 'n_title' },
      inspect_component: { definitionId: DESIGN },
      read_component: { definitionId: DESIGN },
      define_collection: { action: 'update', collectionId: 'posts' },
      edit_collection_layout: { owner: { kind: 'archive', id: 'posts' }, action: 'edit' },
      locate_field: { owner: { kind: 'page', id: home }, nodeId: hero, prop: 'title' },
      read_endpoint: { file: 'src/routes/api/search/+server.ts' },
      create_endpoint: { route: '/api/solar-lead', language: 'ts' },
      update_endpoint: { file: 'src/routes/api/search/+server.ts' },
      delete_endpoint: { file: 'src/routes/api/search/+server.ts' },
      declare_endpoint_variables: { names: ['CRM_KEY'] },
      test_endpoint: { method: 'POST', path: '/api/search?q=chairs' },
      inspect_website: { url: 'https://www.kloof.example.com/menu?ref=private_token' }
    };
    const names = Object.keys(TOOL_ARGS) as ToolName[];
    expect(names.length).toBeGreaterThan(40);
    for (const name of names)
      for (const a of [args[name] ?? {}, {}]) {
        const text = label(name, a, ctx);
        expect(text, name).toBeTruthy();
        expect(text, `${name}: ${text}`).not.toMatch(RAW);
        // Without the run's design, still words.
        expect(label(name, a, { state }), name).not.toMatch(RAW);
      }
  });

  it("names a website it inspects by its host alone, never the address's path or query (#3273)", () => {
    const state = site();
    expect(label('inspect_website', { url: 'https://www.kloof.example.com/menu?ref=secret' }, { state })).toBe(
      'Inspecting the design of kloof.example.com'
    );
    expect(label('inspect_website', { url: 'shop.example.org/about' }, { state })).toBe('Inspecting the design of shop.example.org');
    expect(label('inspect_website', { url: 'www.kloof.example.com:8080/menu' }, { state })).toBe(
      'Inspecting the design of kloof.example.com'
    );
    expect(label('inspect_website', { url: 'not a url at all' }, { state })).toBe('Inspecting a website’s design');
    expect(label('inspect_website', {}, { state })).toBe('Inspecting a website’s design');
  });

  it("names each project brief action, never with the note's own words (#1981)", () => {
    const state = site();
    const brief = (a: Record<string, unknown>) => label('update_project_brief', { ...a, find: 'PRIVATE', text: 'PRIVATE' }, { state });
    expect(brief({ action: 'add_note' })).toBe('Adding a note to the project brief');
    expect(brief({ action: 'set_description' })).toBe('Updating the project description');
    expect(brief({ action: 'read_notes' })).toBe('Reading the project brief notes');
    expect(brief({ action: 'replace_note' })).toBe('Changing a note in the project brief');
    expect(brief({ action: 'remove_note' })).toBe('Removing a note from the project brief');
  });

  it('names the site’s API endpoints by their routes, and variables by name (#1974)', () => {
    const ctx = { state: site() };
    expect(label('list_endpoints', {}, ctx)).toBe('Reading the site’s API endpoints');
    expect(label('read_endpoint', { file: 'src/routes/api/search/+server.ts' }, ctx)).toBe('Reading the /api/search endpoint');
    expect(label('read_endpoint', { file: 'src/routes/about/+page.svelte' }, ctx)).toBe('Reading an API endpoint');
    expect(label('create_endpoint', { route: 'solar-lead', language: 'ts' }, ctx)).toBe('Making the /api/solar-lead endpoint');
    expect(label('update_endpoint', { file: 'src/routes/api/posts/[id]/+server.js' }, ctx)).toBe('Changing the /api/posts/[id] endpoint');
    expect(label('delete_endpoint', { file: 'src/routes/api/leads/solar/+server.ts' }, ctx)).toBe('Deleting the /api/leads/solar endpoint');
    expect(label('declare_endpoint_variables', { names: ['CRM_KEY'] }, ctx)).toBe('Declaring the CRM_KEY variable');
    expect(label('declare_endpoint_variables', { names: ['CRM_KEY', 'CRM_URL'] }, ctx)).toBe('Declaring 2 variables');
    expect(label('test_endpoint', { method: 'POST', path: '/api/search?q=chairs' }, ctx)).toBe('Testing POST /api/search');
    expect(label('test_endpoint', { method: 'GET', path: '/about/' }, ctx)).toBe('Testing an API endpoint');
    expect(label('test_endpoint', { method: 'GET', path: '/api/search' }, ctx)).toBe('Testing GET /api/search');
    expect(label('declare_endpoint_variables', { names: ['bad=name'] }, ctx)).toBe('Declaring variables');
  });

  it('never shows the name of a tool the run does not have', () => {
    expect(label('made_up_tool', {}, { state: site() })).toBe(UNKNOWN_TOOL_LABEL);
    expect(UNKNOWN_TOOL_LABEL).toBe('Trying a step that is not available');
    for (const name of ['made_up_tool', 'toString', 'constructor', '__proto__'])
      expect(label(name, {}, { state: site() }), name).toBe(UNKNOWN_TOOL_LABEL);
    // Nor what an object inherits, from a value a view or a viewport does not have.
    const state = site();
    expect(label('open_in_editor', { view: 'constructor' }, { state })).toBe('Opening the editor view');
    expect(label('open_in_editor', { view: 'export' }, { state })).toBe('Opening Publish');
    expect(label('inspect_layout', { viewport: '__proto__' }, { state })).toBe('Checking the page at desktop width');
    expect(label('set_preview', { viewport: 'constructor', scheme: 'toString' }, { state })).toBe('Changing the preview');
    // Component Studio's bar, in its own words (#1980).
    expect(
      label(
        'set_preview',
        {
          studio: {
            sample: 'long',
            variants: [{ axis: 'tone', option: 'muted' }],
            states: [
              { name: 'a', value: true },
              { name: 'b', value: 1 }
            ]
          }
        },
        { state }
      )
    ).toBe('Switching the preview to Long copy, another variant, other UI states');
    expect(label('set_preview', { studio: { sample: 'toString' } }, { state })).toBe('Changing the preview');
  });

  it('names pages by title whether the call gives an ID, a route or a title', () => {
    const state = site();
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
    for (const ref of [about.id, '/about/', 'about/', 'About'])
      expect(label('open_page', { page: ref }, { state }), ref).toBe('Opening About');
    for (const ref of [about.id, '/about/']) {
      expect(label('read_page', { pageId: ref }, { state }), ref).toBe('Reading About');
      expect(label('inspect_layout', { pageId: ref, viewport: 'phone' }, { state }), ref).toBe('Checking About at phone width');
    }
    expect(label('open_page', { page: 'pg_missing' }, { state })).toBe('Opening a page');
    // set_preview opens a page the same way (#2747), and names it with the settings asked with it.
    expect(label('set_preview', { page: '/about/' }, { state })).toBe('Opening About');
    expect(label('set_preview', { page: about.id, viewport: 'phone' }, { state })).toBe('Switching the preview to Phone, About');
    expect(label('set_preview', { page: 'pg_missing' }, { state })).toBe('Opening a page');
    // Wide desktop (#4730) in the toolbar's own name, and the width it checks at in words.
    expect(label('set_preview', { page: about.id, viewport: 'wide' }, { state })).toBe('Switching the preview to Wide desktop, About');
    expect(label('inspect_layout', { pageId: about.id, viewport: 'wide' }, { state })).toBe('Checking About at wide desktop width');
    for (const route of [about.id, '/about/'])
      expect(label('audit_performance', { route }, { state }), route).toBe('Reading the performance of About');
    // A post's address by its title, the collection's index by its name, read whole and never a title taken for an address.
    const post = state.collections.posts.entries.en_spring;
    const prefix = pagesPrefix(state.collections.posts)!;
    expect(label('audit_performance', { route: `${prefix}${post.slug}/` }, { state })).toBe(
      'Reading the performance of "Spring open studio"'
    );
    expect(label('audit_performance', { route: prefix }, { state })).toBe('Reading the performance of the Posts index');
    expect(label('audit_performance', { route: '/Spring open studio/' }, { state })).toBe('Reading the performance of a page');
    expect(label('audit_performance', { route: `/about/${'x'.repeat(600)}/` }, { state })).toBe('Reading the performance of a page');
    for (const route of ['pg_missing', '/pg_missing/'])
      expect(label('audit_performance', { route }, { state }), route).toBe('Reading the performance of a page');
    expect(label('upsert_page_with_sections', { slug: 'pg_missing' }, { state })).toBe('Building a page');
    expect(label('upsert_page_with_sections', { title: 'Pricing', slug: 'pricing' }, { state })).toBe('Building the Pricing page');
  });

  it('names entries, sections, collections and sources by what the author calls them', () => {
    const state = site();
    const ctx = { state };
    for (const target of ['en_spring', 'Spring open studio'])
      expect(label('open_in_editor', { view: 'entry', target }, ctx)).toBe('Opening "Spring open studio" in Content');
    expect(label('open_in_editor', { view: 'entry', target: 'en_gone' }, ctx)).toBe('Opening an entry in Content');
    const home = state.pages[state.site.homePageId];
    const hero = home.rootIds[0];
    expect(label('open_in_editor', { view: 'section', target: hero }, ctx)).toBe(`Showing "${displayName(state, home.nodes[hero])}"`);
    expect(label('open_in_editor', { view: 'section', target: 'n_gone' }, ctx)).toBe('Showing a section');
    // Asked for on the page the author is on, it is looked for there alone, as the tool looks.
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
    expect(
      label('open_in_editor', { view: 'section', target: hero, page: 'Home' }, { state, shownPageId: about.id, onlyShownPage: true })
    ).toBe('Showing a section');
    expect(label('open_in_editor', { view: 'section', target: about.rootIds[0] }, { state, shownPageId: about.id })).toBe(
      `Showing "${displayName(state, about.nodes[about.rootIds[0]])}"`
    );
    // A page named in the call is where the section is looked for; a page the tool cannot find opens nothing.
    expect(label('open_in_editor', { view: 'section', target: hero, page: 'Home' }, { state, shownPageId: about.id })).toBe(
      `Showing "${displayName(state, home.nodes[hero])}"`
    );
    for (const page of ['pg_missing', ' '])
      expect(label('open_in_editor', { view: 'section', target: hero, page }, ctx), page).toBe('Showing a section');
    // The places #1937 added, named as the tool finds them (#1929): never by an ID.
    expect(label('open_in_editor', { view: 'outline' }, ctx)).toBe('Showing the page outline');
    expect(label('open_in_editor', { view: 'outline', page: about.id }, ctx)).toBe('Showing the outline of About');
    expect(label('open_in_editor', { view: 'component_studio', target: DESIGN }, ctx)).toBe(
      'Opening the Price card component in Component Studio'
    );
    expect(label('open_in_editor', { view: 'component_studio', target: 'proj.gone-abcde' }, ctx)).toBe(
      'Opening a component in Component Studio'
    );
    expect(label('open_in_editor', { view: 'entry_layout', collection: 'posts' }, ctx)).toBe('Opening the Posts layout');
    // Posts' index shows the ready-made cards: the tool opens no index layout for it, so none is named.
    expect(label('open_in_editor', { view: 'archive_layout', collection: 'posts' }, ctx)).toBe("Opening a collection's index layout");
    expect(label('open_in_editor', { view: 'page_seo', page: '/about/' }, ctx)).toBe('Opening Search & sharing for About');
    expect(label('open_in_editor', { view: 'page_settings', page: 'pg_missing' }, ctx)).toBe('Opening the settings of a page');
    for (const view of ['find_replace', 'insert', 'redirects', 'client_review', 'api_endpoints', 'code_workspace'])
      expect(label('open_in_editor', { view }, ctx), view).not.toMatch(RAW);
    expect(label('open_in_editor', { view: 'find_replace', query: 'Acme' }, ctx)).toBe('Opening Find and replace');
    expect(label('read_collection_entry', { collectionId: 'posts', entryId: 'en_spring' }, ctx)).toBe('Reading "Spring open studio"');
    expect(label('upsert_collection_entry', { collectionId: 'posts', title: 'Summer fair' }, ctx)).toBe('Adding "Summer fair" to Posts');
    expect(label('list_collection_entries', { collectionId: 'posts' }, ctx)).toBe('Listing the Posts entries');
    expect(label('inspect_source_sample', { sourceId: 'news' }, ctx)).toBe('Reading sample records from News feed');
    expect(label('define_collection', { action: 'update', collectionId: 'col_missing' }, ctx)).toBe('Changing a collection');
    expect(label('define_collection', { action: 'update', collectionId: 'posts' }, ctx)).toBe('Changing the Posts collection');
    expect(label('upsert_collection_entry', { collectionId: 'posts', entryId: 'en_spring', title: 'New name' }, ctx)).toBe(
      'Updating "Spring open studio" in Posts'
    );
    expect(label('upsert_collection_entry', { collectionId: 'posts', entryId: 'en_gone', title: 'Made up' }, ctx)).toBe(
      'Updating an entry'
    );
    expect(label('write_source_converter', { sourceId: 'news' }, ctx)).toBe('Setting how News feed fills its collection');
    expect(label('inspect_source_sample', { sourceId: 'gone' }, ctx)).toBe('Reading sample records from a source');
    expect(label('connect_collection_list', { query: { collectionId: 'posts' } }, ctx)).toBe('Showing Posts in a list');
    expect(label('connect_collection_list', { query: { collectionId: 'gone' } }, ctx)).toBe('Showing entries in a list');
    expect(label('update_archive_seo', { collectionId: 'posts' }, ctx)).toBe('Updating search settings for the Posts index');
    expect(label('update_archive_seo', { collectionId: 'posts', taxonomy: 'categories', termId: 'cat_news' }, ctx)).toBe(
      'Updating search settings for an archive of Posts'
    );
    expect(label('update_archive_seo', { collectionId: 'col_missing' }, ctx)).toBe('Updating search settings for a collection index');
  });

  it('names the elements of the design a focused run edits', () => {
    const ctx = { state: site(), definitionId: DESIGN };
    expect(label('edit_definition_node', { nodeId: 'n_title' }, ctx)).toBe('Editing "Plan name" in the Price card component');
    expect(label('remove_definition_node', { nodeId: 'n_gone' }, ctx)).toBe('Removing an element from the Price card component');
    expect(label('manage_component_prop', { change: { action: 'set_default', prop: 'price', value: '$9' } }, ctx)).toBe(
      'Setting the default "Price" in the Price card component'
    );
    expect(label('insert_definition_node', { parentId: 'n_root', primitive: 'button' }, ctx)).toBe('Adding a button to "Card"');
    expect(label('manage_component_prop', { change: { action: 'remove', prop: 'price' } }, ctx)).toBe(
      'Removing "Price" from the Price card component'
    );
    expect(label('manage_component_prop', { change: { action: 'remove', prop: 'gone' } }, ctx)).toBe(
      'Removing a property from the Price card component'
    );
    // Reordering and the placement role (#1980).
    expect(label('manage_component_prop', { change: { action: 'order', order: ['price'] } }, ctx)).toBe(
      'Reordering the properties of the Price card component'
    );
    expect(label('set_component_placement', { insertAs: 'element' }, ctx)).toBe('Setting the Price card component to insert as an element');
    expect(label('set_component_placement', { insertAs: null }, ctx)).toBe(
      'Letting the editor choose where the Price card component inserts'
    );
    expect(label('style_definition_element', { partId: 'title', scope: 'base', styles: [] }, ctx)).toBe(
      'Styling "Plan name" in the Price card component'
    );
    expect(label('manage_component_state', { change: { action: 'on_click', nodeId: 'n_root', op: 'toggle' } }, ctx)).toBe(
      'Setting what "Card" does when clicked'
    );
    // Without the run's design, the same calls name nothing by ID.
    expect(label('edit_definition_node', { nodeId: 'n_title' }, { state: ctx.state })).toBe('Editing an element in the component');
  });

  it('labels documents as well as images in the asset search', () => {
    for (const a of [{ query: 'price list' }, {}]) expect(label('search_assets', a, { state: site() })).toBe('Looking through assets');
  });
});
