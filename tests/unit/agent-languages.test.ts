/** Tools a request asks for in any language, and those a small model chooses, driven through the scripted agent harness (helpers/agent-harness.ts). */
import { describe, expect, it } from 'vitest';
import { type AiEvent, type ChatContext } from '@shared/api';
import { type AgentImages, type AgentLibrary, type RunDelegation } from '@agent/orchestrator';
import type { AgentModelAdapter } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { type EditOperation } from '@shared/ops';
import type { AssetRecord, InstanceNode, ProjectState } from '@shared/types';
import { applyOperations } from '@pipeline/apply';
import { STYLE_PROPS } from '@shared/styles';
import { CORE_STYLE_PROPS, CORE_STYLE_VALUE, STYLE_VALUE } from '@agent/selection';
import { setup, FakeAdapter, call, calls, finish, useTempDirs } from './helpers/agent-harness';

useTempDirs();

describe('tools a request asks for in any language (#2342)', () => {
  const lastResult = (adapter: FakeAdapter, i: number) => JSON.parse((adapter.requests[i].items.at(-1) as { content: string }).content);
  const offered = (adapter: FakeAdapter, i = 0) => adapter.requests[i].tools.map((t) => t.name);
  /** The groups request_tools offered on step `i`. */
  const menu = (adapter: FakeAdapter, i = 0) =>
    (
      adapter.requests[i].tools.find((t) => t.name === 'request_tools')?.parameters.properties as
        { groups: { items: { enum: string[] } } } | undefined
    )?.groups.items.enum ?? [];
  const openings = (events: AiEvent[]) => events.filter((e) => e.kind === 'open-editor').map((e) => e.opening);
  /** Wait for the run's question, and give it `answer`. */
  const answerWith = async (env: Awaited<ReturnType<typeof setup>>, runId: string, answer: string) => {
    const asked = () => env.events.find((e) => e.message?.questions?.length)?.message?.questions?.[0];
    for (let i = 0; i < 300 && !asked(); i++) await new Promise((res) => setTimeout(res, 10));
    const q = asked()!;
    expect(env.orch.answer(runId, q.id!, answer)).toBe(true);
    await env.idle();
    return q;
  };
  const ctxOf = (session: ProjectSession): ChatContext => ({
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  });

  // One language other than English stands for them all: none is read by the app, so each reaches the tool the same way.
  it('opens Site styles for the same request in English and Japanese', async () => {
    const english = await setup([() => [call('x', 'open_in_editor', { view: 'site_styles' })], () => finish('Site styles is open.')]);
    await english.run('Open Site Styles');
    expect(offered(english.adapter)).toContain('open_in_editor');
    expect(openings(english.events)).toEqual([{ kind: 'view', view: 'site_styles' }]);
    for (const request of ['サイトスタイルを開いてください']) {
      const env = await setup([
        () => [call('t', 'request_tools', { groups: ['editor_views'] })],
        () => [call('x', 'open_in_editor', { view: 'site_styles' })],
        () => finish('OK.')
      ]);
      await env.run(request);
      // Not offered from the first step, as nothing the app reads asks for it: the menu does, in any language.
      expect(offered(env.adapter), request).not.toContain('open_in_editor');
      expect(menu(env.adapter), request).toContain('editor_views');
      expect(lastResult(env.adapter, 1), request).toMatchObject({ ok: true, opened: ['editor_views'], tools: ['open_in_editor'] });
      expect(offered(env.adapter, 1), request).toContain('open_in_editor');
      expect(env.adapter.requests[1].system, request).toContain('call open_in_editor');
      expect(openings(env.events), request).toEqual([{ kind: 'view', view: 'site_styles' }]);
    }
  });

  it('saves a version asked for in French once the author confirms it, and the English request as before', async () => {
    const english = await setup([() => [call('v', 'save_version', { name: 'Launch', when: 'now' })], () => finish('Saved.')]);
    await english.run('Save a version called Launch');
    expect(english.session.versionsInfo().list.map((v) => v.name)).toEqual(['Launch']);
    expect(english.events.some((e) => e.message?.questions?.length)).toBe(false);
    for (const request of ['Enregistre une version nommée Launch']) {
      const env = await setup([
        () => [call('t', 'request_tools', { groups: ['save_version'] })],
        () => [call('v', 'save_version', { name: 'Launch', when: 'now' })],
        () => finish('OK.')
      ]);
      const r = await env.orch.send(request, ctxOf(env.session));
      const q = await answerWith(env, r.runId!, 'Save version');
      expect(offered(env.adapter), request).not.toContain('save_version');
      expect(menu(env.adapter), request).toContain('save_version');
      expect(offered(env.adapter, 1), request).toContain('save_version');
      expect(q.text).toBe('Save a version of the site as it is now, called “Launch”?');
      expect(q.choices).toEqual(['Save version', 'Cancel']);
      expect(lastResult(env.adapter, 2), request).toMatchObject({ ok: true, saved: { name: 'Launch' } });
      expect(
        env.session.versionsInfo().list.map((v) => v.name),
        request
      ).toEqual(['Launch']);
    }
  });

  it('saves nothing the author declines, and holds back a change planned beside it', async () => {
    let session!: ProjectSession;
    const env = await setup([
      () => [call('t', 'request_tools', { groups: ['save_version'] })],
      () => [
        calls(
          ['v', 'save_version', { name: 'Avant', when: 'now' }],
          [
            'e',
            'apply_operations',
            {
              expectedRevision: session.revision,
              scope: { kind: 'site', targetIds: [] },
              operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Accueil' }]
            }
          ],
          ['d', 'create_download', { filename: 'pages', format: 'csv', content: 'title\nHome\n' }]
        )
      ],
      // A new response is no longer held back: a second version asked for is asked about again.
      () => [call('v2', 'save_version', { name: 'Avant', when: 'now' })],
      () => finish('Nothing saved.')
    ]);
    session = env.session;
    const revision = session.revision;
    const r = await env.orch.send(
      'Enregistre d’abord une version nommée Avant, puis renomme la page d’accueil en Accueil, et fais-moi un CSV des pages',
      ctxOf(session)
    );
    // Each question the run asks, in order, answered Cancel.
    const questions = () => [...new Map(env.events.flatMap((e) => e.message?.questions ?? []).map((q) => [q.id, q])).values()];
    for (const n of [1, 2]) {
      for (let i = 0; i < 300 && questions().length < n; i++) await new Promise((res) => setTimeout(res, 10));
      const q = questions()[n - 1];
      expect(q?.text).toBe('Save a version of the site as it is now, called “Avant”?');
      expect(env.orch.answer(r.runId!, q.id!, 'Cancel')).toBe(true);
    }
    await env.idle();
    const results = (
      env.adapter.requests[2].items.filter((i) => i.kind === 'tool_result') as Array<{ callId: string; content: string }>
    ).map((i) => ({ id: i.callId, result: JSON.parse(i.content) }));
    expect(results.find((x) => x.id === 'v')!.result).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringMatching(/the author did not confirm saving the version "Avant"/) }
    });
    expect(results.find((x) => x.id === 'e')!.result).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringMatching(/did not confirm an earlier step/) }
    });
    expect(results.find((x) => x.id === 'd')!.result).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringMatching(/did not confirm an earlier step/) }
    });
    expect(session.versionsInfo().list).toEqual([]);
    expect(session.revision).toBe(revision);
    const result = env.events.filter((e) => e.message?.result).at(-1)!.message!.result!;
    expect(result.files ?? []).toEqual([]);
  });

  it('makes a file asked for in German, in a question too', async () => {
    const english = await setup([
      () => [call('d', 'create_download', { filename: 'pages', format: 'csv', content: 'title\nHome\n' })],
      () => finish('Here it is.')
    ]);
    await english.run('Give me the page titles as a CSV file', { mode: 'ask' });
    expect(offered(english.adapter)).toContain('create_download');
    for (const request of ['Gib mir die Seitentitel zum Herunterladen']) {
      const env = await setup([
        () => [call('t', 'request_tools', { groups: ['download'] })],
        () => [call('d', 'create_download', { filename: 'pages', format: 'csv', content: 'title\nHome\n' })],
        () => finish('OK.')
      ]);
      const { result } = await env.run(request, { mode: 'ask' });
      expect(offered(env.adapter), request).not.toContain('create_download');
      expect(menu(env.adapter), request).toContain('download');
      // A question is never offered what would change the project or keep a write.
      expect(menu(env.adapter), request).not.toContain('save_version');
      expect(menu(env.adapter), request).not.toContain('save_to_library');
      expect(lastResult(env.adapter, 2), request).toMatchObject({ ok: true, name: 'pages.csv' });
      expect(
        result?.files?.map((f) => f.name),
        request
      ).toEqual(['pages.csv']);
    }
  });

  it('saves a component to the library asked for in another language once the author confirms it', async () => {
    const saved: string[] = [];
    const library: AgentLibrary = {
      list: async () => [],
      save: async (definitionId) => {
        saved.push(definitionId);
        return { ok: true, id: 'saved_new', name: 'Estimador', replaced: false, notes: [] };
      },
      insert: async () => ({ ok: false, message: 'Not here.' })
    };
    let definitionId = '';
    const env = await setup(
      [
        () => [call('t', 'request_tools', { groups: ['save_to_library'] })],
        () => [call('s', 'save_component_to_library', { definitionId })],
        () => finish('OK.')
      ],
      { library }
    );
    const owner = { kind: 'page' as const, id: env.session.state.site.homePageId };
    const section = (
      await env.session.apply(
        { operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] },
        { label: 'Insert' }
      )
    ).results![0].nodeId as string;
    definitionId = (
      await env.session.apply(
        { operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Estimador' }] },
        { label: 'Create' }
      )
    ).results![0].definitionId as string;
    const r = await env.orch.send('Guarda el Estimador en mi biblioteca personal', ctxOf(env.session));
    for (let i = 0; i < 300 && !env.events.some((e) => e.message?.questions?.length); i++) await new Promise((res) => setTimeout(res, 10));
    // Nothing is written while the author is asked.
    expect(saved).toEqual([]);
    const q = await answerWith(env, r.runId!, 'Save to library');
    expect(offered(env.adapter)).not.toContain('save_component_to_library');
    expect(q.text).toMatch(/^Save the component “Estimador” to your personal library/);
    expect(lastResult(env.adapter, 2)).toMatchObject({ ok: true, saved: { savedId: 'saved_new' } });
    expect(saved).toEqual([definitionId]);
  });

  it('refuses a group the step did not offer, a tool asked for in the same response, and a view open_in_editor does not offer', async () => {
    const asked = await setup([() => [call('t', 'request_tools', { groups: ['save_version'] })], () => finish('Switch to Edit.')]);
    await asked.run('Enregistre une version nommée Launch', { mode: 'ask' });
    expect(lastResult(asked.adapter, 1)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/"save_version" is not offered/) }
    });
    expect(asked.session.versionsInfo().list).toEqual([]);

    const early = await setup([
      () => [calls(['t', 'request_tools', { groups: ['editor_views'] }], ['x', 'open_in_editor', { view: 'site_styles' }])],
      () => finish('OK.')
    ]);
    await early.run('Ouvre les styles du site');
    const results = (
      early.adapter.requests[1].items.filter((i) => i.kind === 'tool_result') as Array<{ callId: string; content: string }>
    ).map((i) => JSON.parse(i.content));
    expect(results[0]).toMatchObject({ ok: true });
    expect(results[1]).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(openings(early.events)).toEqual([]);

    // Opening views opens no Import, whatever view the model sends.
    const forged = await setup([
      () => [call('t', 'request_tools', { groups: ['editor_views'] })],
      () => [call('x', 'open_in_editor', { view: 'import' })],
      () => finish('OK.')
    ]);
    await forged.run('Ouvre les styles du site');
    expect(lastResult(forged.adapter, 2)).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/does not open "import"/) }
    });
    expect(openings(forged.events)).toEqual([]);

    // A question in a project open read-only imports nothing, even one that names WordPress, nor makes a file.
    const locked = await setup([
      () => [call('t', 'request_tools', { groups: ['editor_views'] })],
      () => [call('x', 'open_in_editor', { view: 'import' })],
      () => finish('OK.')
    ]);
    locked.session.readOnly = { reason: 'Read-only.', canUnlock: true };
    await locked.run('Ouvre l’import de mon export WordPress', { mode: 'ask' });
    expect(menu(locked.adapter)).not.toContain('import_posts');
    expect(menu(locked.adapter)).not.toContain('download');
    const view = (
      locked.adapter.requests[1].tools.find((t) => t.name === 'open_in_editor')!.parameters.properties as { view: { enum: string[] } }
    ).view.enum;
    expect(view).not.toContain('import');
    expect(lastResult(locked.adapter, 2)).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(openings(locked.events)).toEqual([]);
  });

  it('offers no menu to a request that has every group it could be given, and carries nothing opened to the next request', async () => {
    const env = await setup([() => [call('t', 'request_tools', { groups: ['open_page'] })], () => finish('OK.'), () => finish('Done.')]);
    await env.run('Va à la page À propos');
    expect(offered(env.adapter, 1)).toContain('open_page');
    expect(menu(env.adapter, 1)).not.toContain('open_page');
    await env.run('Change rien');
    expect(offered(env.adapter, 2)).not.toContain('open_page');
    expect(menu(env.adapter, 2)).toContain('open_page');
  });
});

describe('the tools a small model chooses for itself, in any language (#3863)', () => {
  // A small model's window (under FOCUSED_WINDOW_TOKENS) with room for a collection's tools beside the business starter's context.
  const SMALL = { contextWindowTokens: 64_000 };
  const offered = (adapter: FakeAdapter, i = 0) => adapter.requests[i].tools.map((t) => t.name);
  const menu = (adapter: FakeAdapter, i = 0) =>
    (
      adapter.requests[i].tools.find((t) => t.name === 'request_tools')?.parameters.properties as
        { groups: { items: { enum: string[] } } } | undefined
    )?.groups.items.enum ?? [];
  const resultOf = (adapter: FakeAdapter, callId: string) =>
    JSON.parse(
      (adapter.requests.flatMap((r) => r.items).find((i) => i.kind === 'tool_result' && i.callId === callId) as { content: string }).content
    );
  const pageTool = (adapter: FakeAdapter, i = 0) =>
    JSON.stringify(adapter.requests[i].tools.find((t) => t.name === 'upsert_page_with_sections')?.parameters);
  const ctxOf = (session: ProjectSession): ChatContext => ({
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  });
  const COLLECTION_TOOLS = ['define_collection', 'connect_collection_list', 'edit_collection_layout'];

  it('makes a collection asked for in French, as it would one asked for in English: the model asks for the tools, its words never do', async () => {
    for (const request of [
      'Crée un répertoire de nos ateliers, chacun avec sa propre fiche.',
      'Add a collection of our workshops, each with its own page.'
    ]) {
      const env = await setup(
        [
          () => [call('t', 'request_tools', { groups: ['collection_schema'] })],
          // Its entries come on the menu once define_collection may name the collection it makes (#5496).
          () => [
            calls(
              ['c', 'define_collection', { action: 'create', collectionId: 'ateliers', name: 'Ateliers', kind: 'structured' }],
              ['t2', 'request_tools', { groups: ['collection_entries'] }]
            )
          ],
          () => [call('e', 'upsert_collection_entry', { collectionId: 'ateliers', title: 'Tournage' })],
          () => finish('OK.')
        ],
        { capabilities: SMALL }
      );
      await env.run(request);
      // The same first step whatever the language: none of the collection tools, and the group on the menu.
      for (const name of [...COLLECTION_TOOLS, 'upsert_collection_entry'])
        expect(offered(env.adapter), `${request}: ${name}`).not.toContain(name);
      expect(menu(env.adapter), request).toContain('collection_schema');
      expect(resultOf(env.adapter, 't'), request).toMatchObject({
        ok: true,
        opened: ['collection_schema'],
        tools: expect.arrayContaining(['define_collection', 'connect_collection_list'])
      });
      // The collection's shape alone: its entries and layouts are asked for on their own.
      for (const name of ['define_collection', 'connect_collection_list'])
        expect(offered(env.adapter, 1), `${request}: ${name}`).toContain(name);
      for (const name of ['upsert_collection_entry', 'edit_collection_layout'])
        expect(offered(env.adapter, 1), `${request}: ${name}`).not.toContain(name);
      expect(menu(env.adapter, 1), request).not.toContain('collection_schema');
      expect(menu(env.adapter, 1), request).toEqual(expect.arrayContaining(['collection_entries', 'collection_layouts']));
      expect(resultOf(env.adapter, 't2'), request).toMatchObject({ ok: true, opened: ['collection_entries'] });
      expect(offered(env.adapter, 2), request).toContain('upsert_collection_entry');
      expect(resultOf(env.adapter, 'c'), request).toMatchObject({ ok: true });
      expect(resultOf(env.adapter, 'e'), request).toMatchObject({ ok: true });
      expect(
        Object.values(env.session.state.collections.ateliers.entries).map((e) => e.title),
        request
      ).toEqual(['Tournage']);
    }
  });

  it('opens collections and web images in one call for a request in Japanese, and sets the site’s sharing image with the image it brought in', async () => {
    const LOGO = 'https://kiln.example/img/logo.png';
    const fetched: string[] = [];
    const images = (session: ProjectSession): AgentImages => ({
      problem: () => null,
      add: async (runId, image) => {
        fetched.push(image.url);
        const asset: AssetRecord = {
          id: 'a_web1',
          name: 'Logo',
          file: 'static/assets/logo.png',
          mime: 'image/png',
          bytes: 10,
          width: 640,
          height: 480,
          hash: 'logo',
          kind: 'image',
          createdAt: '2026-12-01T00:00:00.000Z'
        };
        const ops: EditOperation[] = [{ type: 'asset.add', asset }];
        const r = await session.apply({ operations: ops }, { label: 'Import image', source: 'ai', runId, history: false });
        return r.ok ? { ok: true, asset, existing: false, ops } : { ok: false, message: r.error!.message };
      }
    });
    const env = await setup(
      [
        () => [call('t', 'request_tools', { groups: ['collection_schema', 'seo', 'import_images'] })],
        () => [
          calls(
            ['c', 'define_collection', { action: 'create', collectionId: 'workshops', name: 'Workshops', kind: 'structured' }],
            ['i', 'import_remote_image', { url: LOGO, alt: 'Kiln logo' }]
          )
        ],
        () => [call('s', 'update_site_seo', { socialImage: 'a_web1' })],
        () => finish('完了しました。')
      ],
      { capabilities: SMALL, images }
    );
    const r = await env.orch.send(
      'https://kiln.example のロゴを取り込んで、サイトの共有画像にしてください。それから工房のコレクションを作ってください。',
      ctxOf(env.session)
    );
    const asked = () => env.events.find((e) => e.message?.questions?.length)?.message?.questions?.[0];
    for (let i = 0; i < 300 && !asked(); i++) await new Promise((res) => setTimeout(res, 10));
    // An address the author did not write in full is shown to them first, however the tool was reached.
    expect(env.orch.answer(r.runId!, asked()!.id!, 'Download this image')).toBe(true);
    await env.idle();
    // The library's images are a small site run's from its first step; the site's settings and the rest are asked for (#5496).
    expect(offered(env.adapter)).toContain('search_assets');
    for (const name of ['update_site_seo', 'update_site_brand', 'import_remote_image'])
      expect(offered(env.adapter), name).not.toContain(name);
    expect(menu(env.adapter)).toEqual(expect.arrayContaining(['collection_schema', 'seo', 'brand', 'import_images']));
    expect(resultOf(env.adapter, 't')).toMatchObject({ ok: true, opened: ['collection_schema', 'seo', 'import_images'] });
    expect(resultOf(env.adapter, 't').tools).toEqual(expect.arrayContaining(['define_collection', 'import_remote_image']));
    // Only what was asked for: no other domain's tools come with them.
    expect(offered(env.adapter, 1)).toEqual(expect.arrayContaining(['define_collection', 'import_remote_image', 'update_site_seo']));
    for (const name of ['upsert_managed_component', 'search_site_content', 'set_preview', 'update_site_brand', 'edit_collection_layout'])
      expect(offered(env.adapter, 1), name).not.toContain(name);
    expect(pageTool(env.adapter, 1)).toBe(pageTool(env.adapter, 0));
    expect(fetched).toEqual([LOGO]);
    expect(resultOf(env.adapter, 's')).toMatchObject({ ok: true });
    expect(env.session.state.site.socialImage).toBe('a_web1');
    expect(env.session.state.collections.workshops).toBeDefined();
  });

  it('types the page tool with the blocks a section’s slots take only once the model asks, whatever words the request uses', async () => {
    const first = async (request: string) => {
      const env = await setup([() => finish('OK.')], { capabilities: SMALL });
      await env.run(request, { scope: 'page' });
      return env.adapter;
    };
    // Words that would have read as a request for blocks ("videos") ask for nothing: the page tool is as it always is.
    const plain = await first('Set the hero heading to “Watch our videos”');
    expect(pageTool(await first('Set the hero heading to “Welcome”'))).toBe(pageTool(plain));
    expect(menu(plain)).toContain('section_blocks');
    const env = await setup([() => [call('t', 'request_tools', { groups: ['section_blocks'] })], () => finish('OK.')], {
      capabilities: SMALL
    });
    await env.run('Mets une vidéo et deux boutons dans la section d’accueil.', { scope: 'page' });
    expect(resultOf(env.adapter, 't')).toMatchObject({ ok: true, opened: ['section_blocks'], tools: ['upsert_page_with_sections'] });
    expect(pageTool(env.adapter, 1)).not.toBe(pageTool(env.adapter, 0));
    expect(pageTool(env.adapter, 1)).toContain('"slots"');
    expect(pageTool(env.adapter, 0)).not.toContain('"slots"');
    expect(menu(env.adapter, 1)).not.toContain('section_blocks');
  });

  it('repeats the request a "continue" carries on once it has left the conversation the model hears in full', async () => {
    const env = await setup([
      () => [
        call('a', 'apply_operations', {
          expectedRevision: 0,
          operations: [
            { type: 'page.create', title: 'Notes' },
            { type: 'node.insert', owner: { kind: 'page', id: '/notes/' }, componentId: 'cta.banner' }
          ]
        })
      ],
      ...Array.from({ length: 40 }, () => () => finish('Not yet.'))
    ]);
    const first = await env.run('Add a blank Notes page');
    expect(first.result).toMatchObject({ incomplete: true });
    /** The editor context of the request the last run sent. */
    const carried = () => {
      const item = env.adapter.requests.at(-1)!.items.findLast((i) => i.kind === 'user' && i.text.startsWith('Continue')) as {
        text: string;
      };
      return JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(item.text)![1]).continuesRequest;
    };
    await env.run('Continue');
    // Still in the conversation the model hears: not repeated.
    expect(carried()).toBeUndefined();
    for (let i = 0; i < 6; i++) await env.run('Continue');
    expect(carried()).toBe('Add a blank Notes page');
  });

  it('repeats the request a "continue" carries on once fitting a small window summarises it away', async () => {
    // Room for the pasted copy at first.
    const caps: Partial<ReturnType<AgentModelAdapter['capabilities']>> = { contextWindowTokens: 1_000_000 };
    const env = await setup(
      [
        () => [
          call('a', 'apply_operations', {
            expectedRevision: 0,
            operations: [
              { type: 'page.create', title: 'Notes' },
              { type: 'node.insert', owner: { kind: 'page', id: '/notes/' }, componentId: 'cta.banner' }
            ]
          })
        ],
        ...Array.from({ length: 40 }, () => () => finish('Not yet.'))
      ],
      { capabilities: caps }
    );
    const pasted = 'y'.repeat(200_000);
    expect((await env.run(`Add a blank Notes page. The copy: ${pasted}`)).result).toMatchObject({ incomplete: true });
    // Room for a request and a reply, not for the pasted request (about 50,000 tokens) replayed in full: it is summarised.
    Object.assign(caps, { contextWindowTokens: 40_000, maxOutputTokens: 1024, contextWindowKnown: true });
    await env.run('Continue');
    const sent = env.adapter.requests.at(-1)!.items.map((it) => (it.kind === 'tool_result' ? '' : it.text));
    expect(sent[0]).toMatch(/^\[Summary of the earlier conversation/);
    expect(sent.join('\n')).not.toContain('y'.repeat(2000));
    const item = sent.findLast((t) => t.startsWith('Continue\n'))!;
    const carried = JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(item)![1]).continuesRequest as string;
    expect(carried).toMatch(/^Add a blank Notes page\. The copy/);
    expect(carried.length).toBeLessThanOrEqual(1501);
  });

  it('keeps a larger model’s English shortcut, and lets it ask for the same tools in any other language', async () => {
    const english = await setup([() => finish('OK.')]);
    await english.run('Replace “Studio” with “Atelier” everywhere on the site');
    expect(offered(english.adapter)).toContain('replace_site_text');
    const french = await setup([() => [call('t', 'request_tools', { groups: ['find_replace'] })], () => finish('OK.')]);
    await french.run('Remplace « Studio » par « Atelier » partout sur le site.');
    expect(offered(french.adapter)).not.toContain('replace_site_text');
    expect(menu(french.adapter)).toContain('find_replace');
    expect(resultOf(french.adapter, 't')).toMatchObject({
      ok: true,
      opened: ['find_replace'],
      tools: ['search_site_content', 'replace_site_text']
    });
    expect(offered(french.adapter, 1)).toContain('replace_site_text');
  });

  it('offers a live-session guest’s request the domains it could be given, never the host’s preview, History, sources or speed', async () => {
    const env = await setup([() => [call('t', 'request_tools', { groups: ['collection_schema'] })], () => finish('OK.')], {
      capabilities: SMALL
    });
    const delegation: RunDelegation = { guestName: 'Sam', grantId: 'g_1', accept: () => null, check: () => null };
    expect(
      await env.orch.send(
        'Crée une collection pour nos ateliers.',
        { ...ctxOf(env.session), mode: 'edit', scope: 'site' },
        undefined,
        undefined,
        delegation
      )
    ).toMatchObject({ ok: true });
    await env.idle();
    expect(menu(env.adapter)).toEqual(expect.arrayContaining(['collection_schema', 'brand', 'seo', 'page_manage', 'find_replace']));
    // Nor a component's design, which a guest never changes.
    for (const g of ['preview', 'undo_redo', 'data_sources', 'performance', 'api_endpoints', 'open_page', 'import_images', 'components'])
      expect(menu(env.adapter), g).not.toContain(g);
    // What it is offered, it gets.
    expect(resultOf(env.adapter, 't')).toMatchObject({ ok: true, opened: ['collection_schema'] });
    expect(offered(env.adapter, 1)).toContain('define_collection');
  });

  describe('collections, the brand, search settings and page management, each a group of its own (#5496)', () => {
    /** The business starter with a blog of one published post, whose posts have pages of their own. */
    const blogged = (s: ProjectState) => {
      Object.assign(
        s,
        applyOperations(s, [
          { type: 'collection.create', collectionId: 'posts' },
          {
            type: 'entry.create',
            collectionId: 'posts',
            entryId: 'en_one',
            title: 'Opening day',
            publishedAt: '2027-01-02',
            draft: false,
            body: ['We open on Saturday.']
          }
        ] as EditOperation[]).state
      );
    };
    const GROUPS: Record<string, string[]> = {
      collection_entries: [
        'list_collection_entries',
        'read_collection_entry',
        'upsert_collection_entry',
        'reorder_collection_entries',
        'read_site_authors',
        'update_site_authors'
      ],
      collection_schema: ['define_collection', 'connect_collection_list', 'update_collection_term'],
      collection_layouts: ['read_layout', 'edit_collection_layout'],
      brand: ['update_site_brand'],
      seo: ['update_site_seo', 'update_page_seo', 'update_archive_seo', 'audit_seo', 'manage_redirects'],
      page_manage: ['manage_pages', 'delete_page']
    };
    const DEFERRED = Object.values(GROUPS).flat();

    it('starts a small site run without any of their tools, each group on the menu', async () => {
      const env = await setup([() => finish('OK.')], { capabilities: SMALL, prepare: blogged });
      await env.run('Make the hero heading shorter', { scope: 'site' });
      for (const name of DEFERRED) expect(offered(env.adapter), name).not.toContain(name);
      expect(offered(env.adapter)).toContain('upsert_page_with_sections');
      expect(menu(env.adapter)).toEqual(expect.arrayContaining(Object.keys(GROUPS)));
      // A site with no collection has no entries or layouts to offer yet: the collection's shape comes first.
      const plain = await setup([() => finish('OK.')], { capabilities: SMALL });
      await plain.run('Make the hero heading shorter', { scope: 'site' });
      expect(menu(plain.adapter)).toEqual(expect.arrayContaining(['collection_schema', 'brand', 'seo', 'page_manage']));
      for (const g of ['collection_entries', 'collection_layouts']) expect(menu(plain.adapter), g).not.toContain(g);
    });

    it.each(Object.keys(GROUPS))('opens %s alone with request_tools, bringing exactly its own tools', async (group) => {
      const env = await setup([() => [call('t', 'request_tools', { groups: [group] })], () => finish('OK.')], {
        capabilities: SMALL,
        prepare: blogged
      });
      await env.run('Do what the author asked', { scope: 'site' });
      expect(resultOf(env.adapter, 't')).toMatchObject({ ok: true, opened: [group] });
      const before = offered(env.adapter, 0);
      const added = offered(env.adapter, 1).filter((n) => !before.includes(n));
      expect(added.sort()).toEqual([...GROUPS[group]].sort());
      expect(menu(env.adapter, 1)).not.toContain(group);
      for (const other of Object.keys(GROUPS).filter((g) => g !== group)) expect(menu(env.adapter, 1), other).toContain(other);
      // Never carried to the next request.
      await env.run('And now the footer', { scope: 'site' });
      expect(menu(env.adapter, 2)).toContain(group);
      for (const name of GROUPS[group]) expect(offered(env.adapter, 2), name).not.toContain(name);
    });

    it('opens the group the editor view a whole-site request comes from is about, from its first step, and only it', async () => {
      /** The deferred tools a step was sent, and the groups on its menu, of these six. */
      const deferred = (adapter: FakeAdapter, i = 0) =>
        offered(adapter, i)
          .filter((n) => DEFERRED.includes(n))
          .sort();
      const closed = (adapter: FakeAdapter, i = 0) =>
        menu(adapter, i)
          .filter((g) => g in GROUPS)
          .sort();
      const others = (g: string) =>
        Object.keys(GROUPS)
          .filter((x) => x !== g)
          .sort();
      /** The editor context of the request the step sent. */
      const sent = (adapter: FakeAdapter, i: number) =>
        (adapter.requests[i].items.find((it) => it.kind === 'user' && it.text.includes('<editor_context>')) as { text: string }).text;
      // The SEO view's Overview: its search settings.
      const seo = await setup([() => [call('t', 'request_tools', { groups: ['collection_entries'] })], () => finish('OK.')], {
        capabilities: SMALL,
        prepare: blogged
      });
      await seo.run('Fix the findings', { scope: 'site', seo: { view: 'overview' } });
      expect(deferred(seo.adapter)).toEqual([...GROUPS.seo].sort());
      expect(closed(seo.adapter)).toEqual(others('seo'));
      // Its note points to the group that brings the post writer, and names the writer once it has come.
      expect(sent(seo.adapter, 0)).toContain('request_tools collection_entries');
      expect(sent(seo.adapter, 0)).not.toContain('upsert_collection_entry a post');
      expect(sent(seo.adapter, 1)).toContain('upsert_collection_entry a post');
      expect(sent(seo.adapter, 1)).not.toContain('request_tools collection_entries');
      // A post open in the Posts workspace, widened to the whole site: its entries, not the collection's shape.
      const post = await setup([() => finish('OK.')], { capabilities: SMALL, prepare: blogged });
      await post.run('Tidy this post', { scope: 'site', post: { collectionId: 'posts', entryId: 'en_one', title: 'Opening day' } });
      expect(deferred(post.adapter)).toEqual([...GROUPS.collection_entries].sort());
      expect(closed(post.adapter)).toEqual(others('collection_entries'));
      // The posts' entry layout open on the canvas, widened to the whole site: its layouts.
      const layout = await setup([() => finish('OK.')], { capabilities: SMALL, prepare: blogged });
      await layout.run('Tighten the layout', {
        scope: 'site',
        template: { collectionId: 'posts', entryId: 'en_one', name: 'Posts' }
      });
      expect(deferred(layout.adapter)).toEqual([...GROUPS.collection_layouts].sort());
      expect(closed(layout.adapter)).toEqual(others('collection_layouts'));
    });

    it('keeps a larger model’s site run as it was: every one of these tools from its first step', async () => {
      const env = await setup([() => finish('OK.')], { prepare: blogged });
      await env.run('Make the hero heading shorter', { scope: 'site' });
      for (const name of [
        'update_site_brand',
        'update_site_seo',
        'update_page_seo',
        'update_archive_seo',
        'audit_seo',
        'define_collection',
        'connect_collection_list',
        'update_collection_term',
        'upsert_collection_entry',
        'edit_collection_layout'
      ])
        expect(offered(env.adapter), name).toContain(name);
      for (const g of Object.keys(GROUPS)) expect(menu(env.adapter), g).not.toContain(g);
    });
  });
});

describe('the advanced style properties a small model asks for (#5306)', () => {
  const SMALL = { contextWindowTokens: 8192 };
  const style = (adapter: FakeAdapter, i: number) =>
    adapter.requests[i].tools.find((t) => t.name === 'style_selected_element')?.parameters as
      { properties: { styles: { items: { properties: { property: { enum: string[] }; value: unknown } } } } } | undefined;
  const properties = (adapter: FakeAdapter, i: number) => style(adapter, i)!.properties.styles.items.properties.property.enum;
  const menu = (adapter: FakeAdapter, i: number) =>
    (
      adapter.requests[i].tools.find((t) => t.name === 'request_tools')?.parameters.properties as
        { groups: { items: { enum: string[] } } } | undefined
    )?.groups.items.enum ?? [];
  const resultOf = (adapter: FakeAdapter, callId: string) =>
    JSON.parse(
      (adapter.requests.flatMap((r) => r.items).find((i) => i.kind === 'tool_result' && i.callId === callId) as { content: string }).content
    );
  const hero = (session: ProjectSession) => {
    const home = session.state.pages[session.state.site.homePageId];
    return { pageId: home.id, nodeId: home.rootIds[0] };
  };
  const ctxOf = (session: ProjectSession): ChatContext => ({
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  });
  const selected = (session: ProjectSession): Partial<ChatContext> => {
    const { pageId, nodeId } = hero(session);
    return { selection: { owner: { kind: 'page', id: pageId }, instancePath: [], nodeId }, selectionLabel: 'Hero' };
  };

  it('offers the core properties first, and every property and value shape once the model asks for advanced_styles', async () => {
    let session!: ProjectSession;
    const env = await setup(
      [
        () => [call('t', 'request_tools', { groups: ['advanced_styles'] })],
        () => [
          call('s', 'style_selected_element', {
            scope: 'base',
            styles: [{ property: 'filter', value: { layers: [{ kind: 'blur', amount: '4px' }] } }]
          })
        ],
        () => finish('Blurred.')
      ],
      { capabilities: SMALL }
    );
    session = env.session;
    await env.run('Floute légèrement cette section', selected(session));
    // The first step: the core properties with plain values, and the group in the menu.
    expect(properties(env.adapter, 0)).toEqual([...CORE_STYLE_PROPS]);
    expect(style(env.adapter, 0)!.properties.styles.items.properties.value).toEqual(CORE_STYLE_VALUE);
    expect(menu(env.adapter, 0)).toContain('advanced_styles');
    // Opened, the next step's style tool takes every property and value shape, and the menu no longer offers the group.
    expect(resultOf(env.adapter, 't')).toMatchObject({ ok: true, opened: ['advanced_styles'], tools: ['style_selected_element'] });
    expect(properties(env.adapter, 1)).toEqual(STYLE_PROPS.map((p) => p.id));
    expect(style(env.adapter, 1)!.properties.styles.items.properties.value).toEqual(STYLE_VALUE);
    expect(menu(env.adapter, 1)).not.toContain('advanced_styles');
    expect(resultOf(env.adapter, 's')).toMatchObject({ ok: true });
    const { pageId, nodeId } = hero(session);
    expect((session.state.pages[pageId].nodes[nodeId] as InstanceNode).overrides?.root?.base).toEqual({
      filter: { layers: [{ kind: 'blur', amount: '4px' }] }
    });
  });

  it('gives a larger model every property from the first step, with no group to ask for', async () => {
    const env = await setup([() => finish('OK.')]);
    await env.run('Make this section a little darker', selected(env.session));
    expect(properties(env.adapter, 0)).toEqual(STYLE_PROPS.map((p) => p.id));
    expect(style(env.adapter, 0)!.properties.styles.items.properties.value).toEqual(STYLE_VALUE);
    expect(menu(env.adapter, 0)).not.toContain('advanced_styles');
  });

  it('opens nothing when a call before it in the same reply kept the run to a page, where no style tool is', async () => {
    const env = await setup(
      [
        () => [
          calls(
            ['w', 'request_wider_scope', { question: 'May I also change the rest of the page?' }],
            ['t', 'request_tools', { groups: ['advanced_styles'] }]
          )
        ],
        () => finish('OK.')
      ],
      // Room for the page's tools once the run is kept to the page.
      { capabilities: { contextWindowTokens: 32_768 } }
    );
    const r = await env.orch.send('Blur this and tidy the page', { ...ctxOf(env.session), ...selected(env.session) });
    let q: { id?: string; choices?: string[] } | undefined;
    for (let i = 0; i < 300 && !q; i++) {
      q = env.events.find((e) => e.message?.questions?.length)?.message?.questions?.[0];
      if (!q) await new Promise((res) => setTimeout(res, 10));
    }
    expect(q?.choices).toContain('Just Home');
    expect(env.orch.answer(r.runId!, q!.id!, 'Just Home')).toBe(true);
    await env.idle();
    expect(resultOf(env.adapter, 't')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('"advanced_styles" no longer brings any tool to this request') }
    });
    expect(env.adapter.requests[1].tools.some((t) => t.name === 'style_selected_element')).toBe(false);
  });
});
