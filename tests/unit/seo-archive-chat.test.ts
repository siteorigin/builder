/**
 * AI chat from the SEO view's Overview or a collection's index or category or tag archive (#1962): the request reaches
 * the whole site and says what the view showed, and update_archive_seo changes an index's or a category's description
 * and the name an archive's search title shows, keeping its address, while a tag's description stays the website's.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { executeTool, toolsForRun, type ToolHost } from '@agent/tools';
import { archivePages } from '@shared/archives';
import { collectionGrantRefusal } from '@shared/collection-grant';
import { ProjectSession } from '../../src/main/project/session';

/** A Journal at /journal/ with an index, a Materials category, a Materials tag and one published entry filed under both. */
function journal(): ProjectState {
  return applyOperations(createStarterState('business', 'Riverside Studio', false), [
    {
      type: 'collection.create',
      collectionId: 'journal',
      name: 'Journal',
      kind: 'editorial',
      route: '/journal/',
      pages: { detail: true, archive: true },
      taxonomies: {
        categories: { label: 'Categories', terms: { materials: { label: 'Materials' } } },
        tags: { label: 'Tags', terms: { clay: { label: 'Clay' } } }
      }
    },
    {
      type: 'entry.create',
      collectionId: 'journal',
      entryId: 'en_glaze',
      title: 'Glazing at home',
      draft: false,
      body: ['Notes.'],
      terms: { categories: ['materials'], tags: ['clay'] }
    }
  ] as EditOperation[]).state;
}

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function open(start: ProjectState) {
  const dir = mkdtempSync(join(tmpdir(), 'so-seo-archive-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, start);
  sessions.push(session);
  return session;
}

/** A host like the orchestrator's over a real session, which holds each batch to the call's grant. */
function sessionHost(session: ProjectSession): ToolHost {
  return {
    state: () => session.state,
    revision: () => session.revision,
    diagnostics: () => session.diagnostics(),
    apply: (operations, expectedRevision, label, key, grants) =>
      session.apply(
        { operations, expectedRevision },
        { label, source: 'ai', idempotencyKey: key, ...(grants?.collectionWrite ? { collectionWrite: grants.collectionWrite } : {}) }
      ),
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => '',
    layoutLimit: () => null,
    siteWide: () => true
  };
}

let n = 0;
const tool = async (h: ToolHost, args: unknown) =>
  (await executeTool('update_archive_seo', JSON.stringify(args), h, `call_${++n}`)) as { ok: boolean; content: Record<string, any> };
const route = (s: ProjectState, term?: { taxonomy: 'categories' | 'tags'; id: string }) =>
  archivePages(s).find(
    (p) => p.collectionId === 'journal' && p.page === 1 && (term ? p.term?.taxonomy === term.taxonomy && p.term.id === term.id : !p.term)
  )?.route;

describe('update_archive_seo', () => {
  it('sets an index’s description and its collection’s name, and a category’s description and name, keeping its address', async () => {
    const session = await open(journal());
    const h = sessionHost(session);
    const materials = route(session.state, { taxonomy: 'categories', id: 'materials' });
    expect(materials).toBeTruthy();

    expect(
      await tool(h, { collectionId: 'journal', description: 'Studio notes on clay and glaze.', name: 'Studio journal' })
    ).toMatchObject({ ok: true });
    expect(session.state.collections.journal.settings).toMatchObject({
      description: 'Studio notes on clay and glaze.',
      name: 'Studio journal'
    });

    expect(
      await tool(h, {
        collectionId: 'journal',
        taxonomy: 'categories',
        termId: 'materials',
        description: 'Clays and glazes we use.',
        name: 'Clay & glaze'
      })
    ).toMatchObject({ ok: true });
    const term = session.state.collections.journal.settings.taxonomies.categories.terms.materials as {
      label: string;
      description?: string;
    };
    expect(term).toMatchObject({ label: 'Clay & glaze', description: 'Clays and glazes we use.' });
    // The entry stays filed under it, and the archive keeps its address.
    expect(session.state.collections.journal.entries.en_glaze.terms?.categories).toEqual(['materials']);
    expect(route(session.state, { taxonomy: 'categories', id: 'materials' })).toBe(materials);

    // "" restores the wording the website writes, for an index as for a category.
    expect(await tool(h, { collectionId: 'journal', description: '' })).toMatchObject({ ok: true });
    expect(session.state.collections.journal.settings.description ?? '').toBe('');
    expect(await tool(h, { collectionId: 'journal', termId: 'materials', description: '' })).toMatchObject({ ok: true });
    expect(
      (session.state.collections.journal.settings.taxonomies.categories.terms.materials as { description?: string }).description ?? ''
    ).toBe('');
  });

  it("sets a term's description and whether search engines may list it, and refuses noindex on an index", async () => {
    const session = await open(journal());
    const h = sessionHost(session);
    const terms = () => session.state.collections.journal.settings.taxonomies.tags.terms;
    expect(
      await tool(h, { collectionId: 'journal', taxonomy: 'tags', termId: 'clay', description: 'All about clay.', noindex: true })
    ).toMatchObject({ ok: true });
    expect(terms().clay).toEqual({ label: 'Clay', description: 'All about clay.', noindex: true });
    expect(await tool(h, { collectionId: 'journal', taxonomy: 'tags', termId: 'clay', noindex: false })).toMatchObject({ ok: true });
    expect(terms().clay).toEqual({ label: 'Clay', description: 'All about clay.' });
    expect(await tool(h, { collectionId: 'journal', taxonomy: 'tags', termId: 'clay', description: '' })).toMatchObject({ ok: true });
    expect(terms().clay).toEqual({ label: 'Clay' });
    // A category's archive takes the same choice.
    expect(await tool(h, { collectionId: 'journal', taxonomy: 'categories', termId: 'materials', noindex: true })).toMatchObject({
      ok: true
    });
    expect(session.state.collections.journal.settings.taxonomies.categories.terms.materials).toMatchObject({ noindex: true });
    const before = structuredClone(session.state);
    expect(await tool(h, { collectionId: 'journal', description: 'The journal.', noindex: false })).toMatchObject({ ok: false });
    expect(await tool(h, { collectionId: 'journal', description: 'The journal.', noindex: true })).toMatchObject({ ok: false });
    const refused = await tool(h, { collectionId: 'journal', noindex: true });
    expect(refused.ok).toBe(false);
    expect(session.state).toEqual(before);
    expect(await tool(h, { collectionId: 'journal', termId: 'clay', name: 'Stoneware clay' })).toMatchObject({ ok: true });
    expect(session.state.collections.journal.settings.taxonomies.tags.terms.clay.label).toBe('Stoneware clay');
  });

  it('names the collections and terms there are when one is not found, and asks for something to change', async () => {
    const session = await open(journal());
    const h = sessionHost(session);
    expect(JSON.stringify((await tool(h, { collectionId: 'blog', description: 'x' })).content)).toMatch(/Collections: journal/);
    expect(JSON.stringify((await tool(h, { collectionId: 'journal', termId: 'glaze', description: 'x' })).content)).toMatch(
      /materials \(categories\).*clay \(tags\)/
    );
    expect(JSON.stringify((await tool(h, { collectionId: 'journal', taxonomy: 'tags', description: 'x' })).content)).toMatch(
      /name the term whose archive to change/
    );
    expect(JSON.stringify((await tool(h, { collectionId: 'journal' })).content)).toMatch(/at least one setting/);
    const before = structuredClone(session.state);
    expect(JSON.stringify((await tool(h, { collectionId: 'journal', description: 'Notes.', name: '  ' })).content)).toMatch(
      /a name has words/
    );
    expect(session.state).toEqual(before);
  });

  it('asks which one when a category and a tag share an ID, and changes the one named', async () => {
    const session = await open(
      applyOperations(journal(), [
        { type: 'collection.createTerm', collectionId: 'journal', taxonomyId: 'tags', label: 'Materials tag', termId: 'materials' }
      ]).state
    );
    const h = sessionHost(session);
    expect(JSON.stringify((await tool(h, { collectionId: 'journal', termId: 'materials', name: 'Matter' })).content)).toMatch(
      /materials.{1,4} is a term of more than one grouping of Journal \(categories, tags\): say which/
    );
    expect(await tool(h, { collectionId: 'journal', taxonomy: 'tags', termId: 'materials', name: 'Matter' })).toMatchObject({ ok: true });
    expect(session.state.collections.journal.settings.taxonomies.tags.terms.materials.label).toBe('Matter');
    expect(session.state.collections.journal.settings.taxonomies.categories.terms.materials.label).toBe('Materials');
  });
});

describe('the archive grant', () => {
  const collections = journal().collections;
  const index = { kind: 'archive' as const, collectionId: 'journal' };
  const category = { kind: 'archive' as const, collectionId: 'journal', term: { taxonomy: 'categories' as const, id: 'materials' } };
  const tag = { kind: 'archive' as const, collectionId: 'journal', term: { taxonomy: 'tags' as const, id: 'clay' } };

  it('lets through only what the tool sends for that one index or archive', () => {
    expect(
      collectionGrantRefusal([{ type: 'collection.update', collectionId: 'journal', description: 'd', name: 'N' }], index, collections)
    ).toBeNull();
    expect(
      collectionGrantRefusal(
        [
          {
            type: 'collection.update',
            collectionId: 'journal',
            termSearch: { taxonomyId: 'categories', termId: 'materials', description: 'd' }
          },
          {
            type: 'collection.renameTerm',
            collectionId: 'journal',
            taxonomyId: 'categories',
            termId: 'materials',
            label: 'M',
            newTermId: 'materials'
          }
        ],
        category,
        collections
      )
    ).toBeNull();
    expect(
      collectionGrantRefusal(
        [{ type: 'collection.renameTerm', collectionId: 'journal', taxonomyId: 'tags', termId: 'clay', label: 'C', newTermId: 'clay' }],
        tag,
        collections
      )
    ).toBeNull();
    expect(
      collectionGrantRefusal(
        [{ type: 'collection.update', collectionId: 'journal', termSearch: { taxonomyId: 'tags', termId: 'clay', noindex: true } }],
        tag,
        collections
      )
    ).toBeNull();
  });

  it('refuses anything else of the collection, another term, a new address, or another collection', () => {
    const refuse = (ops: EditOperation[], grant: typeof index | typeof category | typeof tag) =>
      expect(collectionGrantRefusal(ops, grant, collections), JSON.stringify(ops)).toBeTruthy();
    refuse([{ type: 'collection.update', collectionId: 'journal', route: '/notes/' }], index);
    refuse(
      [
        {
          type: 'collection.update',
          collectionId: 'journal',
          termSearch: { taxonomyId: 'categories', termId: 'materials', description: 'd' }
        }
      ],
      index
    );
    refuse([{ type: 'collection.update', collectionId: 'journal', description: 'd' }], category);
    refuse(
      [{ type: 'collection.update', collectionId: 'journal', termSearch: { taxonomyId: 'categories', termId: 'other', description: 'd' } }],
      category
    );
    refuse(
      [{ type: 'collection.update', collectionId: 'journal', termSearch: { taxonomyId: 'categories', termId: 'clay', description: 'd' } }],
      tag
    );
    refuse(
      [{ type: 'collection.update', collectionId: 'journal', termSearch: { taxonomyId: 'tags', termId: 'other', noindex: true } }],
      tag
    );
    refuse(
      [{ type: 'collection.update', collectionId: 'journal', termSearch: { taxonomyId: 'tags', termId: 'clay', noindex: true } }],
      category
    );
    refuse(
      [
        {
          type: 'collection.renameTerm',
          collectionId: 'journal',
          taxonomyId: 'categories',
          termId: 'materials',
          label: 'M',
          newTermId: 'm'
        }
      ],
      category
    );
    refuse(
      [{ type: 'collection.renameTerm', collectionId: 'journal', taxonomyId: 'categories', termId: 'materials', label: 'M' }],
      category
    );
    refuse(
      [
        {
          type: 'collection.renameTerm',
          collectionId: 'journal',
          taxonomyId: 'categories',
          termId: 'materials',
          label: 'M',
          newTermId: 'materials'
        }
      ],
      index
    );
    refuse([{ type: 'collection.update', collectionId: 'other', description: 'd' }], index);
    refuse([{ type: 'entry.remove', collectionId: 'journal', entryId: 'en_glaze' }], index);
    refuse([], index);
    // Every operation of a batch is checked, and the tool sends at most one of each.
    refuse(
      [
        { type: 'collection.update', collectionId: 'journal', description: 'd' },
        { type: 'collection.update', collectionId: 'journal', route: '/notes/' }
      ],
      index
    );
    refuse(
      [
        { type: 'collection.update', collectionId: 'journal', description: 'd' },
        { type: 'collection.update', collectionId: 'journal', name: 'N' }
      ],
      index
    );
    const rename = {
      type: 'collection.renameTerm' as const,
      collectionId: 'journal',
      taxonomyId: 'categories',
      termId: 'materials',
      label: 'M',
      newTermId: 'materials'
    };
    refuse([rename, { ...rename, label: 'N' }], category);
    // A synced collection's settings are its source's.
    const synced = structuredClone(collections);
    (synced.journal.settings as { sourceId?: string }).sourceId = 'src_wp';
    expect(collectionGrantRefusal([{ type: 'collection.update', collectionId: 'journal', description: 'd' }], index, synced)).toMatch(
      /synced/
    );
  });
});

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : [{ type: 'done' as const, stopReason: 'end' as const, text: 'Done.', toolCalls: [] }]) yield ev;
  }
}
const calls = (...list: Array<[string, string, unknown]>): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: list.map(([id, name, args]) => ({ id, name, arguments: JSON.stringify(args) }))
});
const finish = (text: string): ModelEvent[] => [{ type: 'done', stopReason: 'end', text, toolCalls: [] }];
const editorContext = (req: CanonicalModelRequest) => {
  const user = req.items.find((i) => i.kind === 'user' && i.text.includes('<editor_context>')) as { text: string };
  return JSON.parse(user.text.split('<editor_context>\n')[1].split('\n</editor_context>')[0]) as Record<string, any>;
};

describe('a request sent from the SEO view with no page or post chosen', () => {
  async function setup(turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>) {
    const session = await open(journal());
    const adapter = new FakeAdapter(turns);
    const events: AiEvent[] = [];
    let busy = false;
    const orch = new Orchestrator({
      session: () => session,
      adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
      emit: (e) => events.push(e),
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: (b) => (busy = b)
    });
    const home = session.state.site.homePageId;
    const base: ChatContext = { pageId: home, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280, scope: 'site' };
    const send = async (text: string, ctx: ChatContext) => {
      const r = await orch.send(text, ctx);
      while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
      return r;
    };
    return { session, adapter, send, base };
  }

  it('from a category archive: the model is told which archive, may change the whole site, and writes its description', async () => {
    const env = await setup([
      () => [
        calls(
          ['c1', 'update_archive_seo', { collectionId: 'journal', termId: 'materials', description: 'The clays and glazes we fire.' }],
          ['c2', 'update_site_seo', { baseUrl: 'https://riverside.example' }]
        )
      ],
      () => finish('Wrote the Materials description and set the public URL.')
    ]);
    const materials = route(env.session.state, { taxonomy: 'categories', id: 'materials' });
    const r = await env.send('Write a description for this category and set our public URL to https://riverside.example', {
      ...env.base,
      seo: { view: 'archive', collectionId: 'journal', term: { taxonomy: 'categories', id: 'materials' }, title: 'Materials' }
    });
    expect(r.ok).toBe(true);
    const req = env.adapter.requests[0];
    const ctx = editorContext(req);
    expect(ctx.allowedScope).toBe('whole site');
    expect(ctx.currentPage).toBeUndefined();
    expect(ctx.seoView).toMatchObject({
      open: 'archive',
      collectionId: 'journal',
      taxonomy: 'categories',
      termId: 'materials',
      route: materials,
      description: null
    });
    expect(ctx.seoView.writtenDescription).toMatch(/Materials/);
    expect(req.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['update_archive_seo', 'update_site_seo', 'audit_seo']));
    // Both changes land: the category's description through its grant, and the site's public URL.
    expect(
      (env.session.state.collections.journal.settings.taxonomies.categories.terms.materials as { description?: string }).description
    ).toBe('The clays and glazes we fire.');
    expect(env.session.state.site.baseUrl).toBe('https://riverside.example');
    expect(env.adapter.requests).toHaveLength(2);
  });

  it('from a tag archive: the model is told it can change the description and the search-engine choice', async () => {
    const env = await setup([() => finish('Done.')]);
    expect(
      (
        await env.send('Change this tag’s description', {
          ...env.base,
          seo: { view: 'archive', collectionId: 'journal', term: { taxonomy: 'tags', id: 'clay' }, title: 'Clay' }
        })
      ).ok
    ).toBe(true);
    const ctx = editorContext(env.adapter.requests[0]);
    expect(ctx.seoView).toMatchObject({ open: 'archive', taxonomy: 'tags', termId: 'clay', description: null });
    expect(ctx.seoView).toMatchObject({ noindex: false });
    expect(ctx.seoView.note).toMatch(/changes its description, whether search engines may list it, and its name/);
  });

  it('from a tag given a description and hidden from search engines: the model is told both', async () => {
    const env = await setup([() => finish('Done.')]);
    const terms = env.session.state.collections.journal.settings.taxonomies.tags.terms;
    expect(terms.clay).toBeTruthy();
    // As an import can leave it: the tag's own description, which the website shows.
    const state = structuredClone(env.session.state);
    Object.assign(state.collections.journal.settings.taxonomies.tags.terms.clay, { description: 'Everything clay.', noindex: true });
    const { seoViewGlance } = await import('@agent/seo-view-context');
    const glance = seoViewGlance(state, {
      view: 'archive',
      collectionId: 'journal',
      term: { taxonomy: 'tags', id: 'clay' },
      title: 'Clay'
    });
    expect(glance).toMatchObject({ description: 'Everything clay.', noindex: true });
    expect(glance.note).toMatch(/are asked not to list it/);
  });

  it('from a category hidden from search engines: the model is told, and that it can change it', async () => {
    const env = await setup([() => finish('Done.')]);
    const state = structuredClone(env.session.state);
    Object.assign(state.collections.journal.settings.taxonomies.categories.terms.materials, { noindex: true });
    const { seoViewGlance } = await import('@agent/seo-view-context');
    const glance = seoViewGlance(state, {
      view: 'archive',
      collectionId: 'journal',
      term: { taxonomy: 'categories', id: 'materials' },
      title: 'Materials'
    });
    expect(glance).toMatchObject({ noindex: true });
    expect(glance.note).toMatch(/are asked not to list it/);
    expect(glance.note).toMatch(/whether search engines may list it, and its name/);
  });

  it('from the Overview: the model is told the Overview is open, and may change the whole site', async () => {
    const env = await setup([() => finish('Done.')]);
    expect((await env.send('Fix the SEO findings', { ...env.base, seo: { view: 'overview' } })).ok).toBe(true);
    const ctx = editorContext(env.adapter.requests[0]);
    expect(ctx.allowedScope).toBe('whole site');
    expect(ctx.currentPage).toBeUndefined();
    expect(ctx.seoView).toMatchObject({ open: 'Overview' });
    expect(ctx.seoView.note).toMatch(/audit_seo/);
    // A question from the Overview reads the site.
    const ask = await setup([() => finish('Seven pages need descriptions.')]);
    const { scope: _scope, ...asked } = ask.base;
    expect((await ask.send('What needs fixing?', { ...asked, mode: 'ask', seo: { view: 'overview' } })).ok).toBe(true);
    expect(editorContext(ask.adapter.requests[0])).toMatchObject({
      seoView: { open: 'Overview' },
      allowedScope: 'nothing: this is a read-only question'
    });
  });

  it('refuses one it cannot read, one narrower than the whole site, and one about an archive that has gone', async () => {
    const env = await setup([]);
    const unreadable = 'Your message could not be read. Try sending it again.';
    const seo = { view: 'archive' as const, collectionId: 'journal', title: 'Journal' };
    expect(await env.send('x', { ...env.base, seo: { view: 'nope' } as never })).toMatchObject({ ok: false, message: unreadable });
    expect(await env.send('x', { ...env.base, seo: { ...seo, term: { taxonomy: 'Not a grouping', id: 'x' } } as never })).toMatchObject({
      ok: false,
      message: unreadable
    });
    expect(await env.send('x', { ...env.base, seo: { ...seo, term: { taxonomy: 'page', id: 'x' } } as never })).toMatchObject({
      ok: false,
      message: unreadable
    });
    // A grouping the collection does not have is an archive that has gone, as a term it does not have is.
    expect(await env.send('x', { ...env.base, seo: { ...seo, term: { taxonomy: 'departments', id: 'x' } } as never })).toMatchObject({
      ok: false,
      message: 'Journal is no longer on the site. Choose something in the SEO list, then send again.'
    });
    expect(await env.send('x', { ...env.base, scope: 'page', seo })).toMatchObject({ ok: false, message: unreadable });
    expect(
      await env.send('x', { ...env.base, seo, post: { collectionId: 'journal', entryId: 'en_glaze', title: 'Glazing at home' } })
    ).toMatchObject({ ok: false, message: unreadable });
    expect(await env.send('x', { ...env.base, seo, task: 'component' })).toMatchObject({ ok: false, message: unreadable });
    expect(
      await env.send('x', {
        ...env.base,
        seo: { view: 'archive', collectionId: 'journal', term: { taxonomy: 'categories', id: 'gone' }, title: 'Gone' }
      })
    ).toMatchObject({ ok: false, message: 'Gone is no longer on the site. Choose something in the SEO list, then send again.' });
    expect(env.adapter.requests).toHaveLength(0);
  });
});

describe('the tools a whole-site run is offered', () => {
  it('include update_archive_seo only while the project has a collection', () => {
    const base = { selection: null, codeEnabled: true, definitionOps: false } as const;
    const names = (state: ProjectState) =>
      toolsForRun({ ...base, state, capabilities: { toolCalling: 'native', contextWindowTokens: 100000 } } as never).tools.map(
        (t) => t.name
      );
    expect(names(journal())).toContain('update_archive_seo');
    expect(names(createStarterState('business', 'Riverside Studio', false))).not.toContain('update_archive_seo');
  });
});
