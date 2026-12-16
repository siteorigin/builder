/** Scope authority, page scope, slots and clarification questions, driven through the scripted agent harness (helpers/agent-harness.ts). */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grantsWider, type AiEvent, type ChatContext, type Conversation } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { CanonicalModelRequest } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { LIMITS } from '@agent/orchestrator';
import { operationsOutside, toolDefinitions } from '@agent/tools';
import { canEditContracts, checkAuthority, requestAuthority, singlePageChoice, widenChoices, type Authority } from '@agent/scope';
import { type EditOperation, type OperationType } from '@shared/ops';
import type { InstanceNode } from '@shared/types';
import { compactNode, pageGlance, pageGlanceChars } from '@agent/context';
import { applyOperations } from '@pipeline/apply';
import { estimateRequestTokens } from '@agent/budget';
import { setup, FakeAdapter, call, finish, dirs, type Turn, type SetupOptions, useTempDirs } from './helpers/agent-harness';

useTempDirs();

describe('scope authority', () => {
  async function selectionSetup(turns: Turn[]) {
    const env = await setup(turns);
    return env;
  }
  it('limits a run with a selection to that element until the user approves more', async () => {
    let sessionRef: Awaited<ReturnType<typeof setup>>['session'] | null = null;
    const hero = () => {
      const p = sessionRef!.state.pages[sessionRef!.state.site.homePageId];
      return p.rootIds[0];
    };
    const env = await selectionSetup([
      () => [
        call('a1', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'site', targetIds: [] },
          operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#000080' }]
        })
      ],
      () => [
        call('a2', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'selection', targetIds: [hero()] },
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: sessionRef!.state.site.homePageId },
              nodeId: hero(),
              prop: 'heading',
              value: 'Bold and brief'
            }
          ]
        })
      ],
      () => finish('Shortened the headline.')
    ]);
    sessionRef = env.session;
    const homeId = env.session.state.site.homePageId;
    const ctx = {
      pageId: homeId,
      pageTitle: 'Home',
      selection: { owner: { kind: 'page' as const, id: homeId }, instancePath: [], nodeId: hero() },
      selectionLabel: 'Split hero',
      viewport: 1280
    };
    const r = await env.orch.send('Make this bolder', ctx);
    await env.idle();
    const denied = env.adapter.requests[1].items.at(-1);
    expect(JSON.stringify(denied)).toContain('SCOPE_MISMATCH');
    expect(env.session.state.tokens.overrides['color.brand']).toBeUndefined();
    const heading = (env.session.state.pages[homeId].nodes[hero()] as { props: Record<string, unknown> }).props.heading;
    expect(heading).toBe('Bold and brief');
    expect(r.ok).toBe(true);
  });

  it('widens the scope only after the user says yes', async () => {
    let orchRef: Orchestrator | null = null;
    let runId = '';
    const env = await setup([
      () => [call('w1', 'request_clarification', { question: 'Change the brand colour site-wide?', widenScope: true })],
      () => [
        call('w2', 'apply_operations', {
          expectedRevision: 1,
          scope: { kind: 'site', targetIds: [] },
          operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#000080' }]
        })
      ],
      () => finish('Changed the brand colour.')
    ]);
    orchRef = env.orch;
    const photo = {
      id: 'a_scope001',
      name: 'hero',
      file: 'static/assets/hero-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 1000,
      width: 64,
      height: 48,
      hash: 'h',
      kind: 'image' as const,
      createdAt: '2026-01-01T00:00:00Z'
    };
    expect((await env.session.apply({ operations: [{ type: 'asset.add', asset: photo }] }, { label: 'Import', source: 'user' })).ok).toBe(
      true
    );
    const homeId = env.session.state.site.homePageId;
    const nodeId = env.session.state.pages[homeId].rootIds[0];
    const r = await orchRef.send('Use navy for this and everywhere', {
      pageId: homeId,
      pageTitle: 'Home',
      selection: { owner: { kind: 'page', id: homeId }, instancePath: [], nodeId },
      selectionLabel: 'Split hero',
      viewport: 1280
    });
    runId = r.runId!;
    for (let i = 0; i < 200 && !env.events.some((e) => e.message?.questions); i++) await new Promise((res) => setTimeout(res, 10));
    const q = env.events.find((e) => e.message?.questions)!.message!.questions![0];
    expect(q.choices[0]).toMatch(/Yes, allow/);
    // A picture never answers a scope question, even one in the library (#1968).
    const image = Object.values(env.session.state.assets.assets).find((a) => a.kind === 'image');
    expect(image).toBeDefined();
    expect(orchRef.answer(runId, q.id!, { assetId: image!.id })).toBe(false);
    // Nor is a picture admitted to be added for it.
    expect(orchRef.admitAnswerImage(runId, q.id!)).toBeNull();
    expect(q.answered).toBeUndefined();
    expect(orchRef.answer(runId, q.id!, q.choices[0])).toBe(true);
    while (orchRef.busy) await new Promise((res) => setTimeout(res, 10));
    expect(env.session.state.tokens.overrides['color.brand']).toBe('#000080');
  });

  it('keeps a widening question to its own yes and no, whatever choices the model described (#2537)', async () => {
    const env = await setup([
      // Choices the app drops are never refused, even ones that could not be told apart.
      () => [
        call('w1', 'request_clarification', {
          question: 'Change the brand colour site-wide?',
          widenScope: true,
          choices: [{ label: 'Everywhere', description: 'Every page and the header.' }, 'everywhere']
        })
      ],
      () => finish('Kept it here.')
    ]);
    const homeId = env.session.state.site.homePageId;
    const nodeId = env.session.state.pages[homeId].rootIds[0];
    const r = await env.orch.send('Use navy for this and everywhere', {
      pageId: homeId,
      pageTitle: 'Home',
      selection: { owner: { kind: 'page', id: homeId }, instancePath: [], nodeId },
      selectionLabel: 'Split hero',
      viewport: 1280
    });
    for (let i = 0; i < 200 && !env.events.some((e) => e.message?.questions); i++) await new Promise((res) => setTimeout(res, 10));
    const q = env.events.find((e) => e.message?.questions)!.message!.questions![0];
    expect(q.widen).toBe(true);
    // The whole site, the page the selection is on (#2904), or only the selection.
    expect(q.choices).toEqual(['Yes, allow changes across the whole site', 'Just Home', 'No, only change the selection']);
    expect(q).not.toHaveProperty('choiceDescriptions');
    expect(env.orch.answer(r.runId!, q.id!, q.choices[2])).toBe(true);
    await env.idle();
  });

  it('accepts a typed yes when widening the scope', async () => {
    const env = await setup([
      () => [call('w1', 'request_clarification', { question: 'Change the brand colour site-wide?', widenScope: true })],
      () => [
        call('w2', 'apply_operations', {
          expectedRevision: 0,
          operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#000080' }]
        })
      ],
      () => finish('Changed the brand colour.')
    ]);
    const homeId = env.session.state.site.homePageId;
    const nodeId = env.session.state.pages[homeId].rootIds[0];
    const r = await env.orch.send('Use navy everywhere', {
      pageId: homeId,
      pageTitle: 'Home',
      selection: { owner: { kind: 'page', id: homeId }, instancePath: [], nodeId },
      selectionLabel: 'Split hero',
      viewport: 1280
    });
    for (let i = 0; i < 200 && !env.events.some((e) => e.message?.questions); i++) await new Promise((res) => setTimeout(res, 10));
    env.orch.answer(r.runId!, env.events.find((e) => e.message?.questions)!.message!.questions![0].id!, 'Yes');
    await env.idle();
    expect(env.session.state.tokens.overrides['color.brand']).toBe('#000080');
  });

  it('keeps the selection limit when the typed answer is not a plain yes', async () => {
    const env = await setup([
      () => [call('w1', 'request_clarification', { question: 'Change the brand colour site-wide?', widenScope: true })],
      () => [
        call('w2', 'apply_operations', {
          expectedRevision: 0,
          operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#000080' }]
        })
      ],
      () => finish('Kept it to the hero.')
    ]);
    const homeId = env.session.state.site.homePageId;
    const nodeId = env.session.state.pages[homeId].rootIds[0];
    const r = await env.orch.send('Use navy', {
      pageId: homeId,
      pageTitle: 'Home',
      selection: { owner: { kind: 'page', id: homeId }, instancePath: [], nodeId },
      selectionLabel: 'Split hero',
      viewport: 1280
    });
    for (let i = 0; i < 200 && !env.events.some((e) => e.message?.questions); i++) await new Promise((res) => setTimeout(res, 10));
    env.orch.answer(r.runId!, env.events.find((e) => e.message?.questions)!.message!.questions![0].id!, 'yes but only the hero');
    await env.idle();
    expect(env.session.state.tokens.overrides['color.brand']).toBeUndefined();
    expect(JSON.stringify(env.adapter.requests[1].items.at(-1))).toMatch(/Keep changes within the selection/);
    expect(JSON.stringify(env.adapter.requests[2].items.at(-1))).toContain('SCOPE_MISMATCH');
  });
});

describe('page scope (#513)', () => {
  const starter = () => {
    const state = createStarterState('business', 'Test', false);
    const home = state.site.homePageId;
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!.id;
    return { state, home, about, own: { kind: 'page' as const, id: about }, first: state.pages[about].rootIds[0] };
  };
  const pageCtx = (pageId: string, pageTitle: string): ChatContext => ({
    pageId,
    pageTitle,
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    scope: 'page'
  });
  const editorContext = (req: { items: unknown[] }) =>
    JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec((req.items.at(-1) as { text: string }).text)![1]);
  const toolResult = (req: { items: unknown[] }) => JSON.stringify(req.items.at(-1));

  it('starts a request from the scope it was sent with, and an older one as it was meant', () => {
    const { state, home, about, first, own } = starter();
    expect(requestAuthority(pageCtx(about, 'Old title'), state)).toEqual({ kind: 'page', pageId: about, label: 'the About page' });
    expect(requestAuthority({ ...pageCtx(about, 'About'), scope: 'site' }, state)).toEqual({ kind: 'site' });
    // The chosen scope decides, whatever else the request carries.
    expect(
      requestAuthority(
        { ...pageCtx(about, 'About'), scope: 'site', selection: { owner: own, instancePath: [], nodeId: first }, selectionLabel: 'Intro' },
        state
      )
    ).toEqual({ kind: 'site' });
    expect(
      requestAuthority(
        { ...pageCtx(about, 'About'), selection: { owner: own, instancePath: [], nodeId: first }, selectionLabel: 'Intro' },
        state
      )
    ).toEqual({ kind: 'page', pageId: about, label: 'the About page' });
    // A title read back damaged still names a page.
    expect(requestAuthority({ ...pageCtx('pg_gone', 7 as unknown as string) }, state)).toEqual({
      kind: 'page',
      pageId: 'pg_gone',
      label: 'the current page'
    });
    // Sent before the scope could be chosen: the whole site with nothing selected, the selection with something.
    expect(requestAuthority({ ...pageCtx(home, 'Home'), scope: undefined }, state)).toEqual({ kind: 'site' });
    expect(
      requestAuthority(
        {
          ...pageCtx(about, 'About'),
          scope: undefined,
          selection: { owner: own, instancePath: [], nodeId: first },
          selectionLabel: 'Intro'
        },
        state
      )
    ).toMatchObject({ kind: 'selection', nodeId: first });
    expect(
      requestAuthority(
        {
          ...pageCtx(about, 'About'),
          scope: 'selection',
          selection: { owner: own, instancePath: [], nodeId: first },
          selectionLabel: 'Intro'
        },
        state
      )
    ).toMatchObject({ kind: 'selection', nodeId: first });
    const page: Authority = { kind: 'page', pageId: about, label: 'the About page' };
    expect(canEditContracts(page)).toBe(false);
    expect(widenChoices(page)).toEqual(['Yes, allow changes across the whole site', 'No, only change the About page']);
    // A selection's yes says what it allows in the same words as the note above the choices: the whole site.
    expect(widenChoices({ kind: 'selection' } as Authority)).toEqual([
      'Yes, allow changes across the whole site',
      'No, only change the selection'
    ]);
  });

  it("allows the page's own sections and settings, and nothing beyond them", () => {
    const { state, home, about, own, first } = starter();
    const authority: Authority = { kind: 'page', pageId: about, label: 'the About page' };
    const allow = (...ops: unknown[]) => expect(checkAuthority(state, ops as EditOperation[], authority)).toBeNull();
    const deny = (pattern: RegExp, ...ops: unknown[]) => expect(checkAuthority(state, ops as EditOperation[], authority)).toMatch(pattern);
    // Sections: added at the top level, moved, changed, styled, removed, detached; one added in a batch can be filled in it.
    allow({ type: 'node.insert', owner: own, parentId: null, index: 0, componentId: 'cta.banner' });
    allow({ type: 'node.move', owner: own, nodeId: first, parentId: null, index: 2 });
    allow({ type: 'instance.setProp', owner: own, nodeId: first, prop: 'heading', value: 'Hello' });
    allow({ type: 'node.setStyle', owner: own, nodeId: first, scope: 'base', property: 'paddingBlock', value: { token: 'space.lg' } });
    allow({ type: 'node.remove', owner: own, nodeId: first });
    allow({ type: 'component.detachInstance', owner: own, nodeId: first });
    allow({ type: 'instance.swapComponent', owner: own, nodeId: first, componentId: 'cta.banner' });
    deny(/outside the About page/, {
      type: 'instance.swapComponent',
      owner: { kind: 'page', id: home },
      nodeId: state.pages[home].rootIds[0],
      componentId: 'hero.centered'
    });
    allow(
      { type: 'node.insert', owner: own, newNodeId: 'n_fresh1', componentId: 'cta.banner' },
      { type: 'instance.setProp', owner: own, nodeId: 'n_fresh1', prop: 'heading', value: 'New' }
    );
    // A section copied in from another page; never one copied out of it.
    allow({ type: 'node.copy', owner: { kind: 'page', id: home }, nodeId: state.pages[home].rootIds[0], toOwner: own });
    deny(/node\.copy adds content outside the About page/, {
      type: 'node.copy',
      owner: own,
      nodeId: first,
      toOwner: { kind: 'page', id: home }
    });
    // Its own settings, but not its address or translations, which reach other pages.
    allow({
      type: 'page.update',
      pageId: about,
      title: 'About us',
      navLabel: 'About',
      description: 'Who we are',
      showFooter: false,
      seoTitle: 'About us'
    });
    deny(/page\.update route changes more than the About page/, { type: 'page.update', pageId: about, route: '/team/' });
    // Publishing it is its own too, except where the site keeps an old address working at its route: it takes that over (#1363).
    const drafted = structuredClone(state);
    drafted.pages[about].draft = true;
    expect(checkAuthority(drafted, [{ type: 'page.update', pageId: about, draft: false }], authority)).toBeNull();
    drafted.site.redirects = [{ from: drafted.pages[about].route.toUpperCase(), pageId: home }];
    expect(checkAuthority(drafted, [{ type: 'page.update', pageId: about, draft: false }], authority)).toMatch(
      /page\.update draft publishes the About page at \/about\/, an old address the site keeps sending visitors on from/
    );
    expect(checkAuthority(drafted, [{ type: 'page.update', pageId: about, title: 'About us' }], authority)).toBeNull();
    deny(/linkTranslationTo/, { type: 'page.update', pageId: about, linkTranslationTo: null });
    deny(/another page/, { type: 'page.update', pageId: home, title: 'Start' });
    // Another page, the shared header and footer, site styles and components' designs.
    deny(/outside the About page/, {
      type: 'instance.setProp',
      owner: { kind: 'page', id: home },
      nodeId: state.pages[home].rootIds[0],
      prop: 'heading',
      value: 'Hi'
    });
    deny(/outside the About page/, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId: state.site.shell.header.rootIds[0],
      prop: 'siteName',
      value: 'Hi'
    });
    deny(/node\.insert adds content outside/, { type: 'node.insert', owner: { kind: 'page', id: home }, componentId: 'cta.banner' });
    for (const op of [
      { type: 'page.create', title: 'Team', route: '/team/' },
      { type: 'page.remove', pageId: about, replacementPageId: home },
      { type: 'page.reorder', pageIds: [about, home] },
      { type: 'page.setHome', pageId: about },
      { type: 'page.duplicate', pageId: about },
      { type: 'token.set', tokenId: 'color.brand', value: '#000080' },
      { type: 'site.update', name: 'Other' }
    ])
      deny(/changes more than the About page/, op);
    deny(/adds a new component to the site/, { type: 'component.makeUnique', owner: own, nodeId: first });
    deny(/adds a new component to the site/, { type: 'component.convertToCode', owner: own, nodeId: first });
    deny(/shows on every page it is placed on/, {
      type: 'component.setPropSchema',
      definitionId: (state.pages[about].nodes[first] as InstanceNode).definitionId,
      prop: 'extra',
      schema: { type: 'string', label: 'Extra', default: '' }
    });
    // One operation beyond the page refuses the whole batch.
    deny(
      /changes more than the About page/,
      { type: 'instance.setProp', owner: own, nodeId: first, prop: 'heading', value: 'Hello' },
      { type: 'token.set', tokenId: 'color.brand', value: '#000080' }
    );
    // A page that has gone limits nothing to it.
    const gone = structuredClone(state);
    delete gone.pages[about];
    expect(checkAuthority(gone, [{ type: 'node.remove', owner: own, nodeId: first }], authority)).toBe(
      'The About page is no longer in the site.'
    );
  });

  it('adds only the menu link the page tool asked for to the shared menus', () => {
    const { state, about } = starter();
    const authority: Authority = { kind: 'page', pageId: about, label: 'the About page' };
    const link = (shell: 'header' | 'footer', label = 'About', target = about) =>
      ({
        type: 'instance.listInsert',
        owner: { kind: 'shell', id: shell },
        nodeId: state.site.shell[shell].rootIds[0],
        prop: 'links',
        item: { label, link: { type: 'page', target } }
      }) as EditOperation;
    expect(checkAuthority(state, [link('header')], authority)).toMatch(/outside the About page/);
    expect(checkAuthority(state, [link('header')], authority, { navigation: [link('header')] })).toBeNull();
    expect(checkAuthority(state, [link('footer')], authority, { navigation: [link('footer')] })).toBeNull();
    // Not another link (another label, or the same label to another page), nor the same link in the other menu.
    expect(checkAuthority(state, [link('header', 'Elsewhere')], authority, { navigation: [link('header')] })).toMatch(
      /outside the About page/
    );
    expect(checkAuthority(state, [link('header', 'About', state.site.homePageId)], authority, { navigation: [link('header')] })).toMatch(
      /outside the About page/
    );
    expect(checkAuthority(state, [link('footer')], authority, { navigation: [link('header')] })).toMatch(/outside the About page/);
  });

  it('limits a page run to its page, and starts it with the page and its own tools', async () => {
    let about = '';
    const env = await setup([
      (req) => {
        const names = req.tools.map((t) => t.name);
        expect(names).toContain('upsert_page_with_sections');
        expect(names).not.toContain('update_site_brand');
        const context = editorContext(req);
        expect(context.currentPage.sections.map((s: { id: string }) => s.id)).toEqual(env.session.state.pages[about].rootIds);
        expect(context.currentPage.sections[0]).toMatchObject({ componentId: 'intro.page', text: 'A small studio with a long view' });
        expect(context.allowedScope).toMatch(/^only the About page \(page pg_\w+\): its sections and its own settings/);
        return [
          call('p1', 'apply_operations', {
            expectedRevision: 0,
            operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#000080' }]
          })
        ];
      },
      (req) => {
        expect(toolResult(req)).toMatch(
          /SCOPE_MISMATCH.*token\.set changes more than the About page\. This request is limited to the About page/
        );
        return [
          call('p2', 'upsert_page_with_sections', {
            slug: 'services',
            sections: [{ componentId: 'intro.page', props: { heading: 'Services' } }]
          })
        ];
      },
      (req) => {
        expect(toolResult(req)).toMatch(/SCOPE_MISMATCH.*only build that page, not \/services\//);
        return [
          call('p3', 'upsert_page_with_sections', {
            slug: '/about/',
            removeOtherSections: true,
            sections: [{ componentId: 'intro.page', props: { heading: 'Who we are' } }, { componentId: 'cta.banner' }]
          })
        ];
      },
      () => finish('Rebuilt the About page.')
    ]);
    about = Object.values(env.session.state.pages).find((p) => p.route === '/about/')!.id;
    const { result } = await env.run('Rewrite this page', pageCtx(about, 'About'));
    expect(result?.status).toBe('completed');
    expect(env.session.state.tokens.overrides['color.brand']).toBeUndefined();
    expect(Object.values(env.session.state.pages).some((p) => p.route === '/services/')).toBe(false);
    const page = env.session.state.pages[about];
    expect(page.rootIds.map((id) => env.session.state.components[(page.nodes[id] as InstanceNode).definitionId]?.componentId)).toEqual([
      'intro.page',
      'cta.banner'
    ]);
    expect((page.nodes[page.rootIds[0]] as InstanceNode).props.heading).toBe('Who we are');
  });

  it('widens a page run to the whole site only when the user says yes', async () => {
    const asked = (env: Awaited<ReturnType<typeof setup>>) => env.events.find((e) => e.message?.questions)?.message?.questions?.[0];
    for (const answer of ['yes', 'no'] as const) {
      const env = await setup([
        () => [call('w1', 'request_clarification', { question: 'Make navy the brand colour everywhere?', widenScope: true })],
        (req) => {
          // Allowed: the site's own tools are back.
          expect(req.tools.some((t) => t.name === 'update_site_brand')).toBe(answer === 'yes');
          return [
            call('w2', 'apply_operations', {
              expectedRevision: 0,
              operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#000080' }]
            })
          ];
        },
        () => finish('Done.')
      ]);
      const home = env.session.state.site.homePageId;
      const r = await env.orch.send('Use navy everywhere', pageCtx(home, 'Home'));
      for (let i = 0; i < 200 && !asked(env); i++) await new Promise((res) => setTimeout(res, 10));
      const q = asked(env)!;
      expect(q.choices).toEqual(['Yes, allow changes across the whole site', 'No, only change the Home page']);
      env.orch.answer(r.runId!, q.id!, q.choices[answer === 'yes' ? 0 : 1]);
      await env.idle();
      expect(env.session.state.tokens.overrides['color.brand']).toBe(answer === 'yes' ? '#000080' : undefined);
      if (answer === 'no') {
        expect(JSON.stringify(env.adapter.requests[1].items.at(-1))).toMatch(/Keep changes within the Home page/);
        expect(toolResult(env.adapter.requests[2])).toContain('SCOPE_MISMATCH');
      }
    }
  });

  it('offers the one other page a request names alone, and runs it against that page only (#2611)', async () => {
    const asked = (env: Awaited<ReturnType<typeof setup>>) =>
      env.events
        .filter((e) => e.message?.questions)
        .at(-1)
        ?.message?.questions?.at(-1);
    // The request's own message, as it now reads: after a tool result, it is no longer the last item.
    const requestContext = (req: { items: unknown[] }) =>
      editorContext({
        items: [
          [...req.items]
            .reverse()
            .find(
              (i) => (i as { kind: string; text?: string }).kind === 'user' && (i as { text?: string }).text?.includes('<editor_context>')
            )
        ]
      });
    let home = '';
    let about = '';
    const env = await setup([
      (req) => {
        expect(requestContext(req).allowedScope).toMatch(/^only the Home page/);
        return [
          call('s1', 'request_clarification', { question: 'Proofreading the About page reaches beyond Home. Allow it?', widenScope: true })
        ];
      },
      (req) => {
        // That page's content, tools and limit, and never the whole site's.
        expect(toolResult(req)).toMatch(/You may now change only the About page \(page pg_\w+\)/);
        const context = requestContext(req);
        expect(context.currentPage.id).toBe(about);
        expect(context.currentPage.sections.map((x: { id: string }) => x.id)).toEqual(env.session.state.pages[about].rootIds);
        expect(context.allowedScope).toMatch(/^only the About page \(page pg_\w+\)/);
        expect(req.tools.some((t) => t.name === 'update_site_brand')).toBe(false);
        return [
          call('s2', 'upsert_page_with_sections', {
            slug: '/',
            sections: [{ componentId: 'intro.page', props: { heading: 'Changed from About' } }]
          })
        ];
      },
      (req) => {
        expect(toolResult(req)).toContain('SCOPE_MISMATCH');
        return [
          call('s3', 'apply_operations', {
            expectedRevision: 0,
            operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#000080' }]
          })
        ];
      },
      (req) => {
        expect(toolResult(req)).toMatch(/SCOPE_MISMATCH.*more than the About page/);
        return [
          call('s4', 'upsert_page_with_sections', {
            slug: '/about/',
            removeOtherSections: true,
            sections: [{ componentId: 'intro.page', props: { heading: 'Who we are' } }]
          })
        ];
      },
      (req) => {
        expect(toolResult(req)).not.toMatch(/"isError":true/);
        return finish('Proofread the About page.');
      },
      // The next request in the conversation starts from the scope it was sent with: Home, never the whole site.
      (req) => {
        const context = requestContext(req);
        expect(context.allowedScope).toMatch(/^only the Home page/);
        expect(context.currentPage.id).toBe(home);
        expect(req.tools.some((t) => t.name === 'update_site_brand')).toBe(false);
        return finish('Nothing to change.');
      }
    ]);
    home = env.session.state.site.homePageId;
    about = Object.values(env.session.state.pages).find((p) => p.route === '/about/')!.id;
    const homeBefore = structuredClone(env.session.state.pages[home]);
    const r = await env.orch.send('Proofread the About page', pageCtx(home, 'Home'));
    for (let i = 0; i < 300 && !asked(env); i++) await new Promise((res) => setTimeout(res, 10));
    const q = asked(env)!;
    expect(q.widen).toBe(true);
    expect(q.choices).toEqual(['Yes, allow changes across the whole site', 'Just About', 'No, only change the Home page']);
    // The page alone grants nothing wider: the conversation keeps its scope.
    expect(grantsWider(q, 'Just About')).toBe(false);
    expect(env.orch.answer(r.runId!, q.id!, 'Just About')).toBe(true);
    await env.idle();
    expect(env.session.state.pages[home]).toEqual(homeBefore);
    expect(env.session.state.tokens.overrides['color.brand']).toBeUndefined();
    const page = env.session.state.pages[about];
    expect(page.rootIds).toHaveLength(1);
    expect((page.nodes[page.rootIds[0]] as InstanceNode).props.heading).toBe('Who we are');
    // Landed once.
    expect(env.session.revision).toBe(1);
    const { result } = await env.run('Proofread the About page', pageCtx(home, 'Home'));
    expect(result?.status).toBe('no-changes');
    expect(env.session.revision).toBe(1);
  });

  it('offers the page a selection is on alone, and runs the rest of the request against that page only (#2904)', async () => {
    const asked = (env: Awaited<ReturnType<typeof setup>>) =>
      env.events
        .filter((e) => e.message?.questions)
        .at(-1)
        ?.message?.questions?.at(-1);
    const requestContext = (req: { items: unknown[] }) =>
      editorContext({
        items: [
          [...req.items]
            .reverse()
            .find(
              (i) => (i as { kind: string; text?: string }).kind === 'user' && (i as { text?: string }).text?.includes('<editor_context>')
            )
        ]
      });
    let home = '';
    let about = '';
    const env = await setup([
      () => [
        call('s1', 'request_clarification', {
          question: 'The intro is in a separate block from the selected hero. May I edit just that paragraph on Home?',
          widenScope: true
        })
      ],
      (req) => {
        expect(toolResult(req)).toMatch(
          /You may now change only the Home page \(page pg_\w+\): its sections and its own settings, not other pages/
        );
        const context = requestContext(req);
        expect(context.allowedScope).toMatch(/^only the Home page \(page pg_\w+\)/);
        expect(context.currentPage.id).toBe(home);
        expect(req.tools.some((t) => t.name === 'update_site_brand')).toBe(false);
        // Another page is still out of reach.
        return [
          call('s2', 'upsert_page_with_sections', {
            slug: '/about/',
            removeOtherSections: true,
            sections: [{ componentId: 'intro.page', props: { heading: 'Changed from Home' } }]
          })
        ];
      },
      (req) => {
        expect(toolResult(req)).toContain('SCOPE_MISMATCH');
        return [
          call('s3', 'apply_operations', {
            expectedRevision: 0,
            operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#000080' }]
          })
        ];
      },
      (req) => {
        expect(toolResult(req)).toMatch(/SCOPE_MISMATCH.*more than the Home page/);
        // A section beside the selection, on the same page.
        const second = env.session.state.pages[home].rootIds[1];
        return [
          call('s4', 'apply_operations', {
            expectedRevision: 0,
            operations: [
              { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: second, prop: 'heading', value: 'Beside the hero' }
            ]
          })
        ];
      },
      (req) => {
        expect(toolResult(req)).not.toMatch(/"isError":true/);
        return finish('Changed the intro.');
      },
      // The next request starts from the selection it was sent with: never the page, never the whole site.
      (req) => {
        expect(requestContext(req).allowedScope).not.toMatch(/^only the Home page/);
        expect(req.tools.some((t) => t.name === 'update_site_brand')).toBe(false);
        return finish('Nothing to change.');
      }
    ]);
    home = env.session.state.site.homePageId;
    about = Object.values(env.session.state.pages).find((p) => p.route === '/about/')!.id;
    const aboutBefore = structuredClone(env.session.state.pages[about]);
    const selCtx: ChatContext = {
      pageId: home,
      pageTitle: 'Home',
      selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId: env.session.state.pages[home].rootIds[0] },
      selectionLabel: 'Split hero',
      viewport: 1280
    };
    const r = await env.orch.send('Tighten the intro next to this', selCtx);
    for (let i = 0; i < 300 && !asked(env); i++) await new Promise((res) => setTimeout(res, 10));
    const q = asked(env)!;
    expect(q.widen).toBe(true);
    expect(q.choices).toEqual(['Yes, allow changes across the whole site', 'Just Home', 'No, only change the selection']);
    // The page alone grants nothing wider: the conversation keeps its scope.
    expect(grantsWider(q, 'Just Home')).toBe(false);
    expect(env.orch.answer(r.runId!, q.id!, 'Just Home')).toBe(true);
    await env.idle();
    expect(env.session.state.pages[about]).toEqual(aboutBefore);
    expect(env.session.state.tokens.overrides['color.brand']).toBeUndefined();
    const page = env.session.state.pages[home];
    expect((page.nodes[page.rootIds[1]] as InstanceNode).props.heading).toBe('Beside the hero');
    expect(env.session.revision).toBe(1);
    const { result } = await env.run('Tighten the intro next to this', selCtx);
    expect(result?.status).toBe('no-changes');
  });

  it('offers no single page when the request names several, the open one, none, or one that is gone (#2611)', async () => {
    const state = createStarterState('business', 'Test', false);
    const home = state.site.homePageId;
    const id = (route: string) => Object.values(state.pages).find((p) => p.route === route)!.id;
    const about = id('/about/');
    const onHome: Authority = { kind: 'page', pageId: home, label: 'the Home page' };
    const other = state.site.pageOrder.find((p) => p !== home && p !== about)!;
    const otherTitle = state.pages[other].title;
    expect(singlePageChoice(state, onHome, 'Proofread the About page')).toEqual({
      pageId: about,
      label: 'the About page',
      choice: 'Just About'
    });
    // By its address, or an @ mention, the same.
    expect(singlePageChoice(state, onHome, 'Proofread /about/')?.pageId).toBe(about);
    // A mention's own words name only it: “Home story” here is the About page, mentioned by its ID.
    expect(
      singlePageChoice(state, onHome, `Proofread @[Home story](page:${about})`, [{ kind: 'page', pageId: about, label: 'Home story' }])
        ?.pageId
    ).toBe(about);
    // A section mentioned on another page names that page too.
    expect(
      singlePageChoice(state, onHome, `Proofread @[Hero](section:${other}/n_x) and the About page`, [
        { kind: 'section', pageId: other, nodeId: 'n_x', label: 'Hero' }
      ])
    ).toBeNull();
    // Several pages, the open page with another, or none at all.
    expect(singlePageChoice(state, onHome, `Proofread the About and ${otherTitle} pages`)).toBeNull();
    expect(singlePageChoice(state, onHome, 'Copy the Home hero onto the About page')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Use navy everywhere')).toBeNull();
    expect(singlePageChoice(state, { kind: 'page', pageId: about, label: 'the About page' }, 'Proofread the About page')).toBeNull();
    // Part of another word, or of another address, names nothing.
    expect(singlePageChoice(state, onHome, 'Proofread the Aboutness essay at /team/about/')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Attach /about.pdf to the hero')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Link the hero to /about-us/')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Proofread /about.')?.pageId).toBe(about);
    // A page that has gone, mentioned or named.
    expect(
      singlePageChoice(state, onHome, 'Proofread @[Old](page:pg_gone)', [{ kind: 'page', pageId: 'pg_gone', label: 'Old' }])
    ).toBeNull();
    const gone = structuredClone(state);
    delete gone.pages[about];
    expect(singlePageChoice(gone, onHome, 'Proofread the About page')).toBeNull();
    // Two pages with the same title cannot be told apart.
    const twin = structuredClone(state);
    twin.pages[other] = { ...twin.pages[other], title: 'About' };
    expect(singlePageChoice(twin, onHome, 'Proofread the About page')).toBeNull();
    // Only a run limited to a page is offered one.
    expect(singlePageChoice(state, { kind: 'site' }, 'Proofread the About page')).toBeNull();
    // A selection is offered the page it is on (#2904), named or not; never when its request names another page or
    // reaches beyond one page, nor for one on a component's design or a page that has gone.
    const onHero: Authority = { kind: 'selection', owner: { kind: 'page', id: home }, nodeId: state.pages[home].rootIds[0], label: 'Hero' };
    const homeTitle = state.pages[home].title;
    expect(singlePageChoice(state, onHero, 'Tighten the intro next to this')).toEqual({
      pageId: home,
      label: `the ${homeTitle} page`,
      choice: `Just ${homeTitle}`,
      current: true
    });
    expect(singlePageChoice(state, onHero, `Tighten the intro on the ${homeTitle} page`)?.pageId).toBe(home);
    expect(singlePageChoice(state, onHero, 'Proofread the About page')).toBeNull();
    expect(singlePageChoice(state, onHero, 'Add this to the navigation')).toBeNull();
    expect(singlePageChoice(state, onHero, 'Create a new page for events')).toBeNull();
    expect(
      singlePageChoice(state, { kind: 'selection', owner: { kind: 'component', id: 'c_x' }, nodeId: 'n_x', label: 'Hero' }, 'Tighten this')
    ).toBeNull();
    expect(
      singlePageChoice(gone, { kind: 'selection', owner: { kind: 'page', id: about }, nodeId: 'n_x', label: 'Hero' }, 'Tighten this')
    ).toBeNull();

    // In a run: a request naming two pages is asked the two choices it always was.
    const asked = (env: Awaited<ReturnType<typeof setup>>) => env.events.find((e) => e.message?.questions)?.message?.questions?.[0];
    const env = await setup([
      () => [call('t1', 'request_clarification', { question: 'Allow it?', widenScope: true })],
      () => finish('Done.')
    ]);
    const r = await env.orch.send('Copy the Home hero onto the About page', pageCtx(env.session.state.site.homePageId, 'Home'));
    for (let i = 0; i < 300 && !asked(env); i++) await new Promise((res) => setTimeout(res, 10));
    expect(asked(env)!.choices).toEqual(['Yes, allow changes across the whole site', 'No, only change the Home page']);
    env.orch.answer(r.runId!, asked(env)!.id!, 'No, only change the Home page');
    await env.idle();

    // Offered the page alone, and answered No: the run stays on the page it was sent from.
    const no = await setup([
      () => [call('n1', 'request_clarification', { question: 'Allow it?', widenScope: true })],
      (req) => {
        expect(JSON.stringify(req.items.at(-1))).toMatch(/Keep changes within the Home page/);
        return [
          call('n2', 'upsert_page_with_sections', {
            slug: '/about/',
            sections: [{ componentId: 'intro.page', props: { heading: 'Who we are' } }]
          })
        ];
      },
      (req) => {
        expect(JSON.stringify(req.items.at(-1))).toContain('SCOPE_MISMATCH');
        return finish('Kept to Home.');
      }
    ]);
    const r2 = await no.orch.send('Proofread the About page', pageCtx(no.session.state.site.homePageId, 'Home'));
    for (let i = 0; i < 300 && !asked(no); i++) await new Promise((res) => setTimeout(res, 10));
    expect(asked(no)!.choices).toEqual(['Yes, allow changes across the whole site', 'Just About', 'No, only change the Home page']);
    no.orch.answer(r2.runId!, asked(no)!.id!, 'No, only change the Home page');
    await no.idle();
    expect(no.session.revision).toBe(0);
  });

  it('reads a page title written as an ordinary lowercase word as that word, not the page (#3094)', () => {
    const state = createStarterState('business', 'Test', false);
    const home = state.site.homePageId;
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!.id;
    const services = 'pg_services';
    state.pages[services] = { ...structuredClone(state.pages[about]), id: services, title: 'Services', route: '/services/' };
    state.site.pageOrder.push(services);
    const onHero: Authority = { kind: 'selection', owner: { kind: 'page', id: home }, nodeId: state.pages[home].rootIds[0], label: 'Hero' };
    const onHome: Authority = { kind: 'page', pageId: home, label: 'the Home page' };
    const current = { pageId: home, label: 'the Home page', choice: 'Just Home', current: true };
    // Ordinary words that happen to be another page's title leave the selection's own page on offer.
    expect(singlePageChoice(state, onHero, 'Reorganise this page so visitors see our two services before the gallery')).toEqual(current);
    expect(singlePageChoice(state, onHero, 'Move the bit about pricing above the contact details')).toEqual(current);
    // “page” names it only as its own word on the same line.
    expect(singlePageChoice(state, onHero, 'Move this above our services\nPage speed should stay the same')).toEqual(current);
    expect(singlePageChoice(state, onHero, 'Rewrite the blurb about page-speed improvements')).toEqual(current);
    // A run limited to Home is not offered another page for them either.
    expect(singlePageChoice(state, onHome, 'Write a paragraph describing our services')).toBeNull();
    // The run's own page is still named in lowercase, so a request for it and another page is not offered that one.
    expect(singlePageChoice(state, onHome, 'Update home and the contact page')).toBeNull();
    // Written as the title, or as the page, they still name it.
    expect(singlePageChoice(state, onHero, 'Move this above the Services list')).toBeNull();
    expect(singlePageChoice(state, onHero, 'Copy this onto the services page')).toBeNull();
    expect(singlePageChoice(state, onHero, 'Copy this onto the about   page')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Proofread the services page')?.pageId).toBe(services);
    expect(singlePageChoice(state, onHome, 'Proofread Services')?.pageId).toBe(services);
    expect(singlePageChoice(state, onHome, 'Fix the contact email on the Contact page')?.pageId).toBe(
      state.site.pageOrder.find((id) => state.pages[id].route === '/contact/')
    );
    // A title in a script without capitals is named as written.
    const caseless = structuredClone(state);
    caseless.pages[services] = { ...caseless.pages[services], title: 'お問い合わせ' };
    expect(singlePageChoice(caseless, onHome, 'Proofread お問い合わせ')?.pageId).toBe(services);
    // A titlecase letter is a capital.
    caseless.pages[services] = { ...caseless.pages[services], title: 'ǅuro' };
    expect(singlePageChoice(caseless, onHome, 'Proofread ǅuro')?.pageId).toBe(services);
    expect(singlePageChoice(caseless, onHome, 'Proofread the services pages')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Proofread the services pages')?.pageId).toBe(services);
  });

  it.each([
    ['a large model', undefined],
    ['a small model', { toolCalling: 'constrained-json' as const }],
    // Under the focused tools' window (FOCUSED_WINDOW_TOKENS), with room for the theme catalogue's property signatures and the site
    // and page settings the focused macro tools carry (#1950), request_tools' menu of what the request may ask for (#2342),
    // the brand tool's site motion fields (#3499) and page transition (#3511), the heroes' Heading entrance in their signatures
    // (#3503), the Gallery's image entrance (#3502), the contact form's name the analytics count submissions by (#3613) and the
    // short note on motion in code a widened run writes with (#3512), and how search and read name another installed theme's
    // component (#3800).
    ['a native model with a small window', { contextWindowTokens: 28_300 }],
    ['a small model asked for Svelte by name', { toolCalling: 'constrained-json' as const }, 'Write a custom Svelte countdown']
  ])(
    'lets %s write the code component a page run asked to widen for (#1143)',
    async (_, capabilities, asks = 'Create a countdown as a custom code component') => {
      const asked = (env: Awaited<ReturnType<typeof setup>>) => env.events.find((e) => e.message?.questions)?.message?.questions?.[0];
      const createsCode = (req: CanonicalModelRequest) =>
        JSON.stringify(req.tools.find((t) => t.name === 'apply_operations')?.parameters ?? {}).includes('"component.createCode"');
      const create = { type: 'component.createCode', name: 'Countdown', source: '<p>Soon</p>\n' };
      // How code draws a table (#3444) is only a large model's: a focused run has no room for it in its window.
      const drawsTables = (req: CanonicalModelRequest) =>
        req.system.includes('Table.svelte') || JSON.stringify(req.tools).includes('Table.svelte');
      // A small model asks for the component tools once it may make one (#3863): Svelte, named, is code whatever the language.
      const asksForTools = !!capabilities && !/svelte/i.test(asks);
      for (const answer of ['yes', 'no'] as const) {
        const seen: Array<{ offered: boolean; runes: boolean; table: boolean; motion: boolean }> = [];
        // How code moves (#3512) comes with the code it may write, in brief for a small model.
        const note = (req: CanonicalModelRequest) =>
          seen.push({
            offered: createsCode(req),
            runes: req.system.includes('Svelte 5 runes mode'),
            table: drawsTables(req),
            motion: req.system.includes("'../runtime/motion.js'")
          });
        const env = await setup(
          [
            (req) => {
              expect(req.system).toMatch(/^(?=[^\n]*request_clarification)(?=[^\n]*widenScope: true)[^\n]*make a new component/im);
              note(req);
              return [
                call('w1', 'request_clarification', { question: 'A new component reaches beyond this page. Allow it?', widenScope: true })
              ];
            },
            ...(asksForTools && answer === 'yes'
              ? [
                  (req: CanonicalModelRequest) => {
                    expect(createsCode(req)).toBe(false);
                    return [call('t1', 'request_tools', { groups: ['components'] })];
                  }
                ]
              : []),
            (req) => {
              note(req);
              return [call('c1', 'apply_operations', { expectedRevision: 0, operations: [create] })];
            },
            () => finish('Done.')
          ],
          { codeEnabled: true, capabilities }
        );
        const home = env.session.state.site.homePageId;
        const r = await env.orch.send(asks, pageCtx(home, 'Home'));
        for (let i = 0; i < 300 && !asked(env); i++) await new Promise((res) => setTimeout(res, 10));
        expect(asked(env)!.widen).toBe(true);
        env.orch.answer(r.runId!, asked(env)!.id!, asked(env)!.choices[answer === 'yes' ? 0 : 1]);
        await env.idle();
        const result = env.events.findLast((e) => e.message?.result)?.message?.result;
        expect(seen, JSON.stringify(result)).toEqual([
          { offered: false, runes: false, table: false, motion: false },
          { offered: answer === 'yes', runes: answer === 'yes', table: answer === 'yes' && !capabilities, motion: answer === 'yes' }
        ]);
        expect(Object.values(env.session.state.components).some((d) => d.name === 'Countdown' && d.kind === 'code')).toBe(answer === 'yes');
      }
    }
  );

  it.each([true, false])(
    'lets a small site run write, place, read and patch a new code component once it opens components, Developer mode %s (#4920)',
    async (codeEnabled) => {
      const createsCode = (req: CanonicalModelRequest) =>
        JSON.stringify(req.tools.find((t) => t.name === 'apply_operations')?.parameters ?? {}).includes('"component.createCode"');
      const names = (req: CanonicalModelRequest) => req.tools.map((t) => t.name);
      const resultOf = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);
      const source = '<script>\n  let { label = \'Soon\' } = $props();\n</script>\n\n<p class="countdown">{label}</p>\n';
      const patched = source.replace('<p class="countdown">', '<p class="countdown" aria-live="polite">');
      let id = '';
      let read = { hash: '', revision: -1 };
      let refused: { ok?: boolean; error?: { code?: string; message?: string } } = {};
      let home = '';
      const results: Array<{ ok?: boolean; error?: unknown }> = [];
      const env = await setup(
        [
          (req) => {
            // Nothing in the words opens the group: the model asks for it.
            expect(createsCode(req)).toBe(false);
            return [call('t1', 'request_tools', { groups: ['components'] })];
          },
          ...(codeEnabled
            ? [
                (req: CanonicalModelRequest) => {
                  expect(createsCode(req)).toBe(true);
                  expect(names(req)).toEqual(expect.arrayContaining(['upsert_managed_component', 'read_source', 'apply_source_patch']));
                  // Told it may write a project code component as well as a managed one, and how to place it.
                  expect(req.system).toMatch(
                    /upsert_managed_component[\s\S]*project code component instead with apply_operations component\.createCode, and place it with upsert_page_with_sections/
                  );
                  expect(req.system).toContain('Svelte 5 runes mode');
                  // Its apply_operations writes code alone: a page deleted through it would skip delete_page's replacement.
                  // The whole batch is refused, read as the tool reads it (operations sent as a JSON string).
                  return [
                    call('d1', 'apply_operations', {
                      expectedRevision: env.session.revision,
                      operations: JSON.stringify([
                        { type: 'component.createCode', name: 'Stray', source: '<p>x</p>\n', properties: {} },
                        { type: 'page.remove', pageId: home }
                      ])
                    })
                  ];
                },
                (req: CanonicalModelRequest) => {
                  refused = resultOf(req);
                  return [
                    call('c1', 'apply_operations', {
                      expectedRevision: env.session.revision,
                      operations: [
                        {
                          type: 'component.createCode',
                          name: 'Countdown',
                          source,
                          properties: { label: { type: 'string', label: 'Label', default: 'Soon' } }
                        }
                      ]
                    })
                  ];
                },
                (req: CanonicalModelRequest) => {
                  results.push(resultOf(req));
                  id = Object.values(env.session.state.components).find((d) => d.name === 'Countdown')?.id ?? '';
                  return [call('p1', 'upsert_page_with_sections', { slug: '/', sections: [{ componentId: id }] })];
                },
                (req: CanonicalModelRequest) => {
                  results.push(resultOf(req));
                  return [call('r1', 'read_source', { definitionId: id })];
                },
                (req: CanonicalModelRequest) => {
                  read = resultOf(req);
                  return [
                    call('s1', 'apply_source_patch', {
                      definitionId: id,
                      scope: { kind: 'site' },
                      expectedRevision: read.revision,
                      expectedHash: read.hash,
                      source: patched
                    })
                  ];
                },
                (req: CanonicalModelRequest) => {
                  results.push(resultOf(req));
                  return finish('Added the countdown.');
                }
              ]
            : [
                (req: CanonicalModelRequest) => {
                  // Without Developer mode the group brings the managed component tool alone: no code is written or read.
                  expect(createsCode(req)).toBe(false);
                  expect(names(req)).toContain('upsert_managed_component');
                  expect(names(req)).not.toContain('read_source');
                  expect(names(req)).not.toContain('apply_source_patch');
                  expect(names(req)).not.toContain('apply_operations');
                  return finish('Code needs Developer mode.');
                }
              ])
        ],
        { codeEnabled, capabilities: { toolCalling: 'constrained-json' } }
      );
      home = env.session.state.site.homePageId;
      // A whole-site run from the start, in words that name neither a component nor Svelte.
      const { result } = await env.run('Ajoute un compte à rebours sur mesure à l’accueil.', { scope: 'site' });
      expect(env.adapter.requests).toHaveLength(codeEnabled ? 7 : 2);
      if (!codeEnabled) {
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'no-changes', needs: 'developer-mode' });
        expect(Object.values(env.session.state.components).some((d) => d.kind === 'code' && d.owner === 'project')).toBe(false);
        return;
      }
      expect(result?.status, JSON.stringify(result)).toBe('completed');
      expect(refused).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
      expect(refused.error?.message).toMatch(/takes only component\.createCode, not page\.remove/);
      expect(env.session.state.site.homePageId).toBe(home);
      expect(env.session.state.pages[home]).toBeDefined();
      expect(Object.values(env.session.state.components).some((d) => d.name === 'Stray')).toBe(false);
      for (const r of results) expect(r.error, JSON.stringify(r)).toBeUndefined();
      const def = env.session.state.components[id];
      expect(def).toMatchObject({ kind: 'code', owner: 'project', name: 'Countdown' });
      expect(def.source).toBe(patched);
      expect(Object.values(env.session.state.pages[home].nodes).some((n) => n.kind === 'instance' && n.definitionId === id)).toBe(true);
    }
  );

  it('refuses only what the code-only apply_operations does not offer, and leaves a wider one to its own checks (#4920)', () => {
    const offer = (operations: OperationType[]) =>
      toolDefinitions({ codeEnabled: true, definitionOps: false, operations: new Set(operations), focused: true }).find(
        (t) => t.name === 'apply_operations'
      );
    const args = (ops: unknown[]) => JSON.stringify({ expectedRevision: 0, operations: ops });
    const create = { type: 'component.createCode', name: 'Countdown', source: '<p>Soon</p>\n', properties: {} };
    const remove = { type: 'page.remove', pageId: 'pg_home' };
    expect(operationsOutside(offer(['component.createCode']), args([create]))).toBeNull();
    expect(operationsOutside(offer(['component.createCode']), args([create, remove]))).toMatch(/not page\.remove/);
    // Content mode's apply_operations (several content operations) refuses what it must itself, with its own words.
    expect(operationsOutside(offer(['instance.setProp', 'node.setContent']), args([remove]))).toBeNull();
  });

  it('keeps Shopify sections available to a small model when the author asks for them', async () => {
    const pageTool = (request: CanonicalModelRequest) =>
      JSON.stringify(request.tools.find((t) => t.name === 'upsert_page_with_sections')?.parameters);
    const ordinary = await setup([() => finish('Done.')], { capabilities: { contextWindowTokens: 27_500 } });
    await ordinary.run('Add a section that welcomes visitors.');
    expect(pageTool(ordinary.adapter.requests[0])).toContain('"intro.page"');
    expect(pageTool(ordinary.adapter.requests[0])).not.toContain('"shop.product-grid"');
    // The model asks for the shop (#3863), in whatever words the author used: its sections, and their worked examples, come next.
    for (const request of ['Add a Shopify product grid for the shop.', 'Ajoute une grille de produits de la boutique.']) {
      const shop = await setup([() => [call('t', 'request_tools', { groups: ['shop'] })], () => finish('Done.')], {
        capabilities: { contextWindowTokens: 27_500 }
      });
      await shop.run(request);
      expect(pageTool(shop.adapter.requests[0]), request).not.toContain('"shop.product-grid"');
      expect(JSON.parse((shop.adapter.requests[1].items.at(-1) as { content: string }).content), request).toMatchObject({
        ok: true,
        opened: ['shop'],
        tools: ['upsert_page_with_sections']
      });
      expect(pageTool(shop.adapter.requests[1]), request).toContain('"shop.product-grid"');
      // The worked examples, found by the request's words, show a shop's section once it may place one.
      if (request.startsWith('Add'))
        expect(shop.adapter.requests[1].items.find((item) => item.kind === 'user')?.text, request).toContain('"shop.product-grid"');
    }
  });

  it('offers no single page when the request creates pages, names a new address, or reaches the navigation (#2905)', () => {
    const state = createStarterState('business', 'Test', false);
    const home = state.site.homePageId;
    const contact = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    expect(contact.title).toBe('Contact');
    const onHome: Authority = { kind: 'page', pageId: home, label: 'the Home page' };
    // The two requests the issue reports.
    expect(
      singlePageChoice(
        state,
        onHome,
        'Create an Appeal page (route /appeal/) and update Home/navigation so visitors find it; include the contact email link.'
      )
    ).toBeNull();
    expect(
      singlePageChoice(
        state,
        onHome,
        'Create or update Committee (/committee/), Contact (/contact/), and Minutes (/minutes/) pages with their details.'
      )
    ).toBeNull();
    // Each reason alone.
    expect(singlePageChoice(state, onHome, 'Put the contact email on /appeal/')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Create an Appeal page with the contact email')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Add a new page for donations, with the contact email')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Add the Contact page to the navigation')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Put the contact email in the footer')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Update the Committee and Contact pages')).toBeNull();
    // The open page named before a slash is named.
    expect(singlePageChoice(state, onHome, 'Update Home/Contact with the new phone number')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Update Home/hero and fix the Contact page')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Update Contact/Home')).toBeNull();
    // From the review of #2905: a second action, a shared part named plainly, an address however written.
    expect(singlePageChoice(state, onHome, 'Add a map to Contact and create an Appeal page')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Add Contact to the menu')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Update the footer and fix Contact')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Update the Committee & Contact pages')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Move the Contact form to route:/appeal/')).toBeNull();
    expect(singlePageChoice(state, onHome, 'Move the Contact form to /appeal_final/')).toBeNull();
    // A request for one other page still gets it.
    expect(singlePageChoice(state, onHome, 'Fix the contact email on the Contact page')?.pageId).toBe(contact.id);
    expect(singlePageChoice(state, onHome, 'Add a map to the Contact page')?.pageId).toBe(contact.id);
    expect(singlePageChoice(state, onHome, 'Add an FAQ to the Contact page')?.pageId).toBe(contact.id);
    expect(singlePageChoice(state, onHome, 'Create a booking form on /contact/')?.pageId).toBe(contact.id);
    expect(singlePageChoice(state, onHome, 'Link the Contact hero to https://example.com/donate/')?.pageId).toBe(contact.id);
    expect(singlePageChoice(state, onHome, 'Add a dinner menu to Contact')?.pageId).toBe(contact.id);
    expect(singlePageChoice(state, onHome, 'Hide the header on the Contact page')?.pageId).toBe(contact.id);
    expect(singlePageChoice(state, onHome, 'Change the Contact heading to “Helpful pages”')?.pageId).toBe(contact.id);
    expect(singlePageChoice(state, onHome, 'Make the Contact page easier to scan')?.pageId).toBe(contact.id);
    expect(singlePageChoice(state, onHome, 'Add an FAQ for the Contact page')?.pageId).toBe(contact.id);
    expect(singlePageChoice(state, onHome, 'Point the button to /contact/?from=/donate/')?.pageId).toBe(contact.id);
    expect(singlePageChoice(state, onHome, 'Link the Contact hero to https://example.com/donate-about/')?.pageId).toBe(contact.id);
  });

  it('refuses a request whose scope does not match what it carries', async () => {
    const env = await setup([], { managed: ['hero.split'] });
    const home = env.session.state.site.homePageId;
    const sel = { owner: { kind: 'page' as const, id: home }, instancePath: [], nodeId: env.session.state.pages[home].rootIds[0] };
    const unreadable = 'Your message could not be read. Try sending it again.';
    expect(await env.orch.send('Hi', { ...pageCtx(home, 'Home'), selection: sel, selectionLabel: 'Hero' })).toEqual({
      ok: false,
      message: unreadable
    });
    expect(await env.orch.send('Hi', { ...pageCtx(home, 'Home'), scope: 'selection' })).toEqual({ ok: false, message: unreadable });
    expect(await env.orch.send('Hi', { ...pageCtx(home, 'Home'), scope: 'everything' as never })).toEqual({
      ok: false,
      message: unreadable
    });
    expect(await env.orch.send('Hi', { ...pageCtx(home, 'Home'), mode: 'ask' })).toEqual({ ok: false, message: unreadable });
    expect(await env.orch.send('Hi', pageCtx('pg_gone', 'Prices'))).toEqual({
      ok: false,
      message: 'Prices is no longer in the site. Choose what to change, then send again.'
    });
    // An element chosen on another page, or in a component's design, is never this page's selection.
    const about = Object.values(env.session.state.pages).find((p) => p.route === '/about/')!.id;
    expect(await env.orch.send('Hi', { ...pageCtx(about, 'About'), scope: 'selection', selection: sel, selectionLabel: 'Hero' })).toEqual({
      ok: false,
      message: unreadable
    });
    const design = Object.values(env.session.state.components).find((d) => d.tree)!;
    expect(
      await env.orch.send('Hi', {
        ...pageCtx(home, 'Home'),
        scope: 'selection',
        selection: { owner: { kind: 'component', id: design.id }, instancePath: [], nodeId: design.tree!.rootIds[0] },
        selectionLabel: 'Root'
      })
    ).toEqual({ ok: false, message: unreadable });
    expect(await env.orch.send('Hi', { ...pageCtx(home, 'Home'), component: { id: design.id, name: design.name } })).toEqual({
      ok: false,
      message: unreadable
    });
    expect(await env.orch.send('Hi', { ...pageCtx(home, 'Home'), mode: 'review' as never })).toEqual({ ok: false, message: unreadable });
    expect(await env.orch.send('Hi', { ...pageCtx(home, 7 as unknown as string) })).toEqual({ ok: false, message: unreadable });
    // A shared part is the header or the footer, whatever the request says it is about.
    expect(
      await env.orch.send('Hi', {
        ...pageCtx(home, 'Home'),
        scope: 'selection',
        selection: { owner: { kind: 'shell', id: 'constructor' }, instancePath: [], nodeId: 'n_x' },
        selectionLabel: 'X'
      })
    ).toEqual({ ok: false, message: unreadable });
    expect(
      await env.orch.send('Hi', {
        ...pageCtx(home, 'Home'),
        scope: undefined,
        selection: { owner: { kind: 'shell', id: 'constructor' }, instancePath: [], nodeId: 'n_x' },
        selectionLabel: 'X'
      })
    ).toEqual({ ok: false, message: unreadable });
    // The header or footer, chosen on this page, is.
    for (const shell of ['header', 'footer'] as const) {
      const root = env.session.state.site.shell[shell].rootIds[0];
      const fine = await env.orch.send('Hi', {
        ...pageCtx(home, 'Home'),
        scope: 'selection',
        selection: { owner: { kind: 'shell', id: shell }, instancePath: [], nodeId: root },
        selectionLabel: shell
      });
      expect(fine.ok, shell).toBe(true);
      await env.idle();
    }
  });

  it('ends a request whose page was removed before it started, without holding the project', async () => {
    for (const failing of [false, true]) await removedBeforeStart(failing);
  });

  async function removedBeforeStart(abortFails: boolean) {
    const dir = mkdtempSync(join(tmpdir(), 'so-agent-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
    const adapter = new FakeAdapter([() => finish('Done.')]);
    let open!: () => void;
    const gate = new Promise<void>((res) => (open = res));
    const events: AiEvent[] = [];
    const orch = new Orchestrator({
      session: () => session,
      // The adapter is prepared while the author goes on editing.
      adapter: async () => (await gate, { adapter, model: 'fake', provider: 'openai' }),
      emit: (e) => events.push(e),
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: () => undefined
    });
    const about = Object.values(session.state.pages).find((p) => p.route === '/about/')!.id;
    expect((await orch.send('Tidy this page', pageCtx(about, 'About'))).ok).toBe(true);
    expect(
      (
        await session.apply(
          {
            operations: [{ type: 'page.remove', pageId: about, replacementPageId: session.state.site.homePageId }],
            expectedRevision: session.revision
          },
          { label: 'Remove About', source: 'user' }
        )
      ).ok
    ).toBe(true);
    // Letting go of the project can fail (a disk that cannot be written): that is said, never a clean end.
    if (abortFails) session.abortRun = async () => Promise.reject(new Error('disk full'));
    open();
    while (orch.busy) await new Promise((res) => setTimeout(res, 10));
    const result = [...events].reverse().find((e) => e.message?.result)?.message?.result;
    expect(adapter.requests).toHaveLength(0);
    if (abortFails) {
      expect(result).toMatchObject({
        status: 'failed',
        summary:
          'About is no longer in the site. The request could not let go of the project (disk full). Reopen the project before going on.'
      });
      return;
    }
    expect(result).toMatchObject({ status: 'failed', summary: 'About is no longer in the site. Nothing in the site was changed.' });
    // Nothing is held: the author's next change goes straight in.
    expect(
      (
        await session.apply(
          { operations: [{ type: 'site.update', name: 'Still mine' }], expectedRevision: session.revision },
          { label: 'Rename', source: 'user' }
        )
      ).ok
    ).toBe(true);
  }

  it('keeps links an earlier request left on other pages for a run that may connect them', async () => {
    const env = await setup([
      // The whole site: About's banner links to a page that does not exist yet.
      () => [
        call('l1', 'upsert_page_with_sections', {
          slug: '/about/',
          sections: [{ componentId: 'cta.banner', props: { heading: 'Talk to us', primaryLink: '/contact-us/' } }]
        })
      ],
      () => finish('Done.'),
      () => finish('Done.'),
      // Continued on Home alone, once the page exists.
      () => finish('Nothing else to do here.'),
      // Continued with the whole site.
      () => finish('Connected.')
    ]);
    const state = () => env.session.state;
    const home = state().site.homePageId;
    const about = Object.values(state().pages).find((p) => p.route === '/about/')!.id;
    const banner = () =>
      Object.values(state().pages[about].nodes).find(
        (n) => n.kind === 'instance' && state().components[n.definitionId]?.componentId === 'cta.banner'
      ) as InstanceNode;
    const first = await env.run('Point the About banner at a Contact us page');
    expect(first.result).toMatchObject({
      incomplete: true,
      pendingLinks: [expect.objectContaining({ route: '/contact-us/', pageId: about })]
    });
    expect(
      (
        await env.session.apply(
          { operations: [{ type: 'page.create', title: 'Contact us', route: '/contact-us/' }], expectedRevision: env.session.revision },
          { label: 'Add page', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const contact = Object.values(state().pages).find((p) => p.route === '/contact-us/')!.id;
    // Limited to Home, the run may not connect About's link: it says so, and keeps it.
    const second = await env.run('continue', pageCtx(home, 'Home'));
    expect(second.result).toMatchObject({
      incomplete: true,
      pendingLinks: [expect.objectContaining({ route: '/contact-us/', pageId: about })]
    });
    expect(second.result?.summary).toMatch(
      /Links to \/contact-us\/ on other pages are still waiting, because this request may change only the Home page\. To connect them, choose Whole site and reply "continue"\.$/
    );
    // Continue would send the same limited request again, so it is not offered as the way on.
    expect(second.result?.summary).not.toMatch(/Press Continue/);
    expect(banner().props.primaryLink).toEqual({ type: 'none', target: '' });
    // The whole site connects it.
    const third = await env.run('continue', { ...pageCtx(home, 'Home'), scope: 'site' });
    expect(third.result?.status).toBe('completed');
    expect(third.result?.incomplete).toBeUndefined();
    expect(banner().props.primaryLink).toEqual({ type: 'page', target: contact });
  });

  it('is not partial when connecting the links puts the project back as it was at a limit: nothing was kept (#741)', async () => {
    let about = '';
    let contact = '';
    const banner = () =>
      Object.values(env.session.state.pages[about].nodes).find(
        (n) => n.kind === 'instance' && env.session.state.components[n.definitionId]?.componentId === 'cta.banner'
      ) as InstanceNode;
    const env = await setup([
      () => [
        call('l1', 'upsert_page_with_sections', {
          slug: '/about/',
          sections: [{ componentId: 'cta.banner', props: { heading: 'Talk to us', primaryLink: '/contact-us/' } }]
        })
      ],
      () => finish('Done.'),
      () => finish('Done.'),
      // Continued: the only change clears the link the author connected, which the run then connects again.
      () => [
        call('c1', 'apply_operations', {
          expectedRevision: env.session.revision,
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: about },
              nodeId: banner().id,
              prop: 'primaryLink',
              value: { type: 'none', target: '' }
            }
          ]
        })
      ],
      () => [call('r1', 'read_project', {})],
      () => [call('r2', 'read_project', {})]
    ]);
    about = Object.values(env.session.state.pages).find((p) => p.route === '/about/')!.id;
    const first = await env.run('Point the About banner at a Contact us page');
    expect(first.result).toMatchObject({ status: 'partial', pendingLinks: [expect.objectContaining({ route: '/contact-us/' })] });
    expect(
      (
        await env.session.apply(
          { operations: [{ type: 'page.create', title: 'Contact us', route: '/contact-us/' }], expectedRevision: env.session.revision },
          { label: 'Add page', source: 'user' }
        )
      ).ok
    ).toBe(true);
    contact = Object.values(env.session.state.pages).find((p) => p.route === '/contact-us/')!.id;
    expect(
      (
        await env.session.apply(
          {
            operations: [
              {
                type: 'instance.setProp',
                owner: { kind: 'page', id: about },
                nodeId: banner().id,
                prop: 'primaryLink',
                value: { type: 'page', target: contact }
              }
            ],
            expectedRevision: env.session.revision
          },
          { label: 'Link', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const entries = env.session.historyInfo().entries.length;
    const turns = LIMITS.modelTurns;
    LIMITS.modelTurns = 2;
    try {
      const { result } = await env.run('continue', { scope: 'site' });
      expect(result).toMatchObject({ status: 'failed', error: 'turn limit', canUndo: false });
      expect(result?.incomplete).toBeUndefined();
      expect(result?.summary).toBe('Stopped after the limit of 2 model replies without making any changes.');
    } finally {
      LIMITS.modelTurns = turns;
    }
    expect(banner().props.primaryLink).toEqual({ type: 'page', target: contact });
    expect(env.session.historyInfo().entries).toHaveLength(entries);
  });

  it('sends the request without the page glance when only that keeps it inside a known window', async () => {
    const caps = { contextWindowKnown: true, maxOutputTokens: 2000 } as const;
    // Long enough that both windows below give the glance room for every section's text: only the fit decides.
    const text = `Tidy this page. ${'Keep the tone warm, the copy short and every heading plain. '.repeat(400)}`;
    // Measured once with room to spare, at a window that still offers the small tool set.
    const roomy = await setup([() => finish('Done.')], { capabilities: { ...caps, contextWindowTokens: 60_000 } });
    await roomy.run(text, pageCtx(roomy.session.state.site.homePageId, 'Home'));
    const req = roomy.adapter.requests[0];
    expect(editorContext(req).currentPage.sections).toHaveLength(8);
    const needed = estimateRequestTokens(req.system, req.tools, req.items);
    expect(pageGlanceChars(needed)).toBeGreaterThan(JSON.stringify(editorContext(req).currentPage, null, 1).length);
    // One token short of room for the reply: the sections go without their words, every one still listed by ID.
    for (const [window, words] of [
      [needed + 1024, true],
      [needed + 1023, false]
    ] as const) {
      const env = await setup([() => finish('Done.')], { capabilities: { ...caps, contextWindowTokens: window } });
      const { result } = await env.run(text, pageCtx(env.session.state.site.homePageId, 'Home'));
      expect(result?.error, String(window)).toBeUndefined();
      const sent = editorContext(env.adapter.requests[0]).currentPage;
      expect(sent).toMatchObject({ id: env.session.state.site.homePageId, title: 'Home' });
      expect(
        sent.sections.map((x: { id: string }) => x.id),
        String(window)
      ).toEqual(env.session.state.pages[env.session.state.site.homePageId].rootIds);
      expect(
        sent.sections.some((x: { text?: string }) => x.text),
        String(window)
      ).toBe(words);
    }
  });
});

describe('slots in the page context (#670)', () => {
  const editorContext = (req: { items: unknown[] }) =>
    JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec((req.items.at(-1) as { text: string }).text)![1]);
  const LEFT = {
    label: 'Left column',
    description: 'Cards and supporting copy',
    categories: ['layout' as const],
    componentIds: ['media.gallery'],
    primitives: ['text' as const],
    max: 4
  };
  /** The slots of an empty Split, as the model reads them. */
  const EMPTY_SPLIT = {
    left: {
      label: 'Left column',
      description: 'Cards and supporting copy',
      count: 0,
      childIds: [],
      contract: { categories: ['layout'], componentIds: ['media.gallery'], primitives: ['text'], max: 4 }
    },
    right: { label: 'Right column', count: 0, childIds: [] },
    shut: { label: 'Closed', count: 0, childIds: [], contract: { max: 0 } }
  };
  /**
   * The business starter with a project Split (two columns, a closed third slot and one its design never shows) on Home:
   * one holding a heading and a nested Split, and one inside a container in a Section. Another on About.
   */
  function slotted() {
    let state = createStarterState('business', 'Test', false);
    const home = state.site.homePageId;
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!.id;
    const page = { kind: 'page' as const, id: home };
    const run = (...ops: EditOperation[]) => {
      const r = applyOperations(state, ops);
      state = r.state;
      return r.results as Array<{ nodeId: string; definitionId: string }>;
    };
    const [{ definitionId: split }] = run({
      type: 'component.upsert',
      name: 'Split',
      category: 'layout',
      properties: {},
      nodes: [
        { kind: 'element', id: 'root', children: ['l', 'r', 's'] },
        { kind: 'slot', id: 'l', slot: 'left' },
        { kind: 'slot', id: 'r', slot: 'right' },
        { kind: 'slot', id: 's', slot: 'shut' }
      ],
      slots: { left: LEFT, right: { label: 'Right column' }, shut: { label: 'Closed', max: 0 } }
    } as EditOperation);
    // A declared slot the design places nowhere is not one a placement shows.
    state.components[split].slots!.unused = { label: 'Never shown' };
    const [{ nodeId: outer }] = run({ type: 'node.insert', owner: page, parentId: null, index: 0, definitionId: split });
    const [{ nodeId: heading }] = run({ type: 'node.insert', owner: page, parentId: outer, slot: 'left', primitive: 'heading' });
    const [{ nodeId: inner }] = run({ type: 'node.insert', owner: page, parentId: outer, slot: 'left', definitionId: split });
    const [{ nodeId: section }] = run({ type: 'node.insert', owner: page, parentId: null, index: 1, componentId: 'layout.section' });
    const [{ nodeId: stack }] = run({ type: 'node.insert', owner: page, parentId: section, slot: 'content', primitive: 'stack' });
    const [{ nodeId: boxed }] = run({ type: 'node.insert', owner: page, parentId: stack, definitionId: split });
    const [{ nodeId: elsewhere }] = run({
      type: 'node.insert',
      owner: { kind: 'page', id: about },
      parentId: null,
      index: 0,
      definitionId: split
    });
    return { state, home, about, split, outer, heading, inner, section, stack, boxed, elsewhere };
  }
  type Glanced = { id: string; text?: string; slotInfo?: Record<string, unknown>; instances?: Array<Record<string, unknown>> };
  async function open(fixture: ReturnType<typeof slotted>, turns: Turn[], opts: SetupOptions = {}) {
    const env = await setup(turns, opts);
    env.session.state = fixture.state;
    return env;
  }

  it('reports every shown slot of each placement on the active page, empty ones too, with its contract', async () => {
    const f = slotted();
    // A stored slot is only what was filled: the empty ones are on no placement.
    expect(Object.keys((f.state.pages[f.home].nodes[f.outer] as InstanceNode).slots!)).toEqual(['left']);
    for (const scope of ['page', 'site'] as const) {
      const env = await open(f, [() => finish('Done.')]);
      await env.run('Add a card to the right column', { pageId: f.home, pageTitle: 'Home', scope });
      const context = editorContext(env.adapter.requests[0]);
      const sections = context.currentPage.sections as Glanced[];
      expect(
        sections.map((x) => x.id),
        scope
      ).toEqual(f.state.pages[f.home].rootIds);
      expect(sections[0].slotInfo, scope).toStrictEqual({
        ...EMPTY_SPLIT,
        left: { ...EMPTY_SPLIT.left, count: 2, childIds: [f.heading, f.inner] }
      });
      // Nested placements, in a slot or in a container, by what holds them.
      expect(sections[0].instances, scope).toStrictEqual([
        { id: f.inner, componentId: f.split, name: 'Split', parentId: f.outer, slot: 'left', slotInfo: EMPTY_SPLIT }
      ]);
      expect(sections[1], scope).toMatchObject({ id: f.section, componentId: 'layout.section' });
      expect(sections[1].slotInfo, scope).toStrictEqual({
        content: {
          ...f.state.components[(f.state.pages[f.home].nodes[f.section] as InstanceNode).definitionId].slots!.content,
          count: 1,
          childIds: [f.stack]
        }
      });
      expect(sections[1].instances, scope).toStrictEqual([
        { id: f.boxed, componentId: f.split, name: 'Split', parentId: f.stack, slotInfo: EMPTY_SPLIT }
      ]);
      expect(context.currentPage.slotDetailsOmitted, scope).toBeUndefined();
      expect(JSON.stringify(context.currentPage), scope).not.toContain(f.elsewhere);
      expect(JSON.stringify(context.currentPage), scope).not.toContain('Never shown');
      expect(env.adapter.requests[0].system, scope).toContain('slotInfo');
    }
  });

  it('gives read_page and a selection the same slots, and lists child IDs where the tree stops', () => {
    const f = slotted();
    const page = f.state.pages[f.home];
    const node = compactNode(f.state, page, f.outer) as { slotInfo: Record<string, unknown>; slots: Record<string, unknown[]> };
    // The children follow in `slots`, so their IDs are not said twice.
    expect(node.slotInfo).toStrictEqual({
      left: { label: 'Left column', description: 'Cards and supporting copy', count: 2, contract: EMPTY_SPLIT.left.contract },
      right: { label: 'Right column', count: 0 },
      shut: { label: 'Closed', count: 0, contract: { max: 0 } }
    });
    expect(node.slots.left).toHaveLength(2);
    const cut = compactNode(f.state, page, f.outer, 4) as { slotInfo: Record<string, { childIds?: string[] }>; slots?: unknown };
    expect(cut.slots).toBeUndefined();
    expect(cut.slotInfo.left.childIds).toEqual([f.heading, f.inner]);
    expect(cut.slotInfo.right.childIds).toEqual([]);
  });

  it("lists all of code's slots, and leaves out a damaged declaration without losing what its slot holds", () => {
    const f = slotted();
    const page = f.state.pages[f.home];
    const code = structuredClone(f.state);
    code.components[f.split] = { ...code.components[f.split], kind: 'code', tree: undefined, source: '' };
    expect(Object.keys(compactNode(code, code.pages[f.home], f.outer).slotInfo as object)).toEqual(['left', 'right', 'shut', 'unused']);
    const treeless = structuredClone(f.state);
    treeless.components[f.split].tree = undefined;
    expect(compactNode(treeless, treeless.pages[f.home], f.outer)).not.toHaveProperty('slotInfo');
    const damaged = structuredClone(f.state);
    for (const bad of [{ label: '' }, { label: 'Left column', max: -1 }]) {
      damaged.components[f.split].slots!.left = bad;
      const node = compactNode(damaged, page, f.outer) as { slotInfo: object; slots: { left: unknown[] } };
      expect(Object.keys(node.slotInfo)).toEqual(['right', 'shut']);
      expect(node.slots.left).toHaveLength(2);
    }
    // The nested placement it holds is still found.
    expect((pageGlance(damaged, f.home, 4096)!.sections as Glanced[])[0].instances).toMatchObject([{ id: f.inner, slot: 'left' }]);
  });

  it('fits the slots into the room there is, never listing fewer sections than without them', () => {
    const f = slotted();
    const seen = new Set<string>();
    for (const indent of [undefined, 1])
      for (let max = 100; max <= 4096; max += 7) {
        const label = `${max} ${indent ?? 'compact'}`;
        const plain = pageGlance(f.state, f.home, max, indent, false);
        const g = pageGlance(f.state, f.home, max, indent);
        if (!plain) {
          expect(g, label).toBeNull();
          continue;
        }
        expect(JSON.stringify(g, null, indent).length, label).toBeLessThanOrEqual(max);
        const sections = g!.sections as Glanced[];
        expect(
          sections.map((x) => x.id),
          label
        ).toEqual((plain.sections as Glanced[]).map((x) => x.id));
        expect(g!.omittedSections, label).toBe(plain.omittedSections);
        // A placement lists every slot it shows or none, with each count and contract.
        const listed = sections.flatMap((x) => [x, ...(x.instances ?? [])]).filter((x) => x.slotInfo) as Array<{
          id: string;
          slotInfo: Record<string, { count: number; childIds?: string[]; description?: string }>;
        }>;
        for (const x of listed)
          if (x.id !== f.section)
            expect(x.slotInfo, label).toMatchObject({
              left: { contract: EMPTY_SPLIT.left.contract },
              right: { count: 0 },
              shut: { contract: { max: 0 } }
            });
        const all = listed.flatMap((x) => Object.values(x.slotInfo));
        // The first two sections hold two placements with slots each.
        const expected = 2 * Math.min(2, sections.length);
        const complete = listed.length === expected && all.every((x) => x.childIds) && listed.some((x) => x.slotInfo.left?.description);
        if (!expected) continue;
        const flagFits = JSON.stringify({ ...plain, slotDetailsOmitted: true }, null, indent).length <= max;
        expect(!!g!.slotDetailsOmitted || complete || !flagFits, label).toBe(true);
        seen.add(complete ? 'complete' : !listed.length ? 'none' : listed.length < expected ? 'some' : 'trimmed');
      }
    expect([...seen].sort()).toEqual(['complete', 'none', 'some', 'trimmed']);
  });

  it('drops the words, then descriptions, then child IDs, then the deepest placements, each only when it has to', () => {
    const f = slotted();
    type Slot = { description?: string; childIds?: string[] };
    type Glance = { sections: Glanced[]; slotDetailsOmitted?: boolean };
    const size = (g: unknown) => JSON.stringify(g).length;
    const read = (g: Glance) => {
      const rows = g.sections.flatMap((x) => [x, ...((x.instances ?? []) as unknown as Glanced[])]).filter((x) => x.slotInfo);
      const slots = rows.flatMap((x) => Object.values(x.slotInfo as Record<string, Slot>));
      return {
        words: g.sections.some((x) => x.text),
        descriptions: slots.some((x) => x.description),
        childIds: slots.every((x) => x.childIds),
        rows: rows.map((x) => x.id),
        flag: g.slotDetailsOmitted
      };
    };
    const all = [f.outer, f.inner, f.section, f.boxed];
    const at = (max: number) => pageGlance(f.state, f.home, max) as unknown as Glance;
    /** The glance one character too small for this one. */
    const under = (g: Glance) => at(size(g) - 1);
    const full = at(100_000);
    expect(read(full)).toEqual({ words: true, descriptions: true, childIds: true, rows: all, flag: undefined });
    expect(at(size(full))).toStrictEqual(full);
    const wordless = under(full);
    expect(read(wordless)).toEqual({ words: false, descriptions: true, childIds: true, rows: all, flag: undefined });
    const brief = under(wordless);
    expect(read(brief)).toEqual({ words: false, descriptions: false, childIds: true, rows: all, flag: true });
    const counted = under(brief);
    expect(read(counted)).toEqual({ words: false, descriptions: false, childIds: false, rows: all, flag: true });
    // Both sections' own slots outlast what is nested in them: the last nested placement goes first.
    const fewer = under(counted);
    expect(read(fewer).rows).toEqual([f.outer, f.inner, f.section]);
    const slotless = pageGlance(f.state, f.home, 100_000, undefined, false)!;
    expect(JSON.stringify(slotless)).not.toMatch(/slotInfo|instances|slotDetailsOmitted/);
    // No room for any placement: the omission is still said, giving up the words for it when it must.
    const bare = {
      ...slotless,
      sections: (slotless.sections as Glanced[]).map(({ text: _text, ...x }) => {
        const { lists: _lists, ...rest } = x as Glanced & { lists?: unknown };
        return rest;
      })
    };
    const flagged = { ...bare, slotDetailsOmitted: true };
    expect(at(size(flagged))).toStrictEqual(flagged);
  });

  it('gives back the words and IDs when only an oversized placement had to go, and names the section it sits in by its key', () => {
    const f = slotted();
    const state = structuredClone(f.state);
    // The Section's slot says far more than the glance can hold; the Splits say little.
    const wide = state.components[(state.pages[f.home].nodes[f.section] as InstanceNode).definitionId];
    wide.slots!.content = { ...wide.slots!.content, categories: Array.from({ length: 600 }, () => 'layout' as const) };
    (state.pages[f.home].nodes[f.outer] as InstanceNode).id = 'n_damaged1';
    const g = pageGlance(state, f.home, 4096)!;
    const sections = g.sections as Glanced[];
    expect(g.slotDetailsOmitted).toBe(true);
    expect(sections[1].slotInfo).toBeUndefined();
    expect(sections.some((x) => x.text)).toBe(true);
    expect(sections[0]).toMatchObject({
      id: f.outer,
      slotInfo: { left: { description: 'Cards and supporting copy', childIds: [f.heading, f.inner] } }
    });
    expect(sections[0].instances).toMatchObject([{ id: f.inner, parentId: f.outer }]);
  });

  it('lists a few of the components a long allowlist names, and counts the rest', () => {
    const f = slotted();
    const componentIds = Array.from({ length: 50 }, (_, i) => `studio.card-${i}`);
    f.state.components[f.split].slots!.left = { label: 'Cards', componentIds };
    const info = compactNode(f.state, f.state.pages[f.home], f.outer).slotInfo as { left: { contract: unknown } };
    expect(info.left.contract).toStrictEqual({ componentIds: componentIds.slice(0, 8), moreComponentIds: 42 });
  });

  it('leaves slot details out of a selection when only that keeps it inside a known window', async () => {
    const f = slotted();
    // An author's own property by that name is content, not a slot summary.
    f.state.components[f.split].properties.slotInfo = { type: 'string', label: 'Note', default: '' };
    (f.state.pages[f.home].nodes[f.outer] as InstanceNode).props.slotInfo = 'The author’s own words';
    const caps = { contextWindowKnown: true, maxOutputTokens: 2000 } as const;
    const text = `Tidy this. ${'Keep the tone warm, the copy short and every heading plain. '.repeat(1800)}`;
    const ctx = {
      pageId: f.home,
      pageTitle: 'Home',
      scope: 'selection' as const,
      selection: { owner: { kind: 'page' as const, id: f.home }, instancePath: [], nodeId: f.outer },
      selectionLabel: 'Split'
    };
    const roomy = await open(f, [() => finish('Done.')], { capabilities: { ...caps, contextWindowTokens: 60_000 } });
    await roomy.run(text, ctx);
    const req = roomy.adapter.requests[0];
    expect(editorContext(req).selection.node.slotInfo.right).toEqual({ label: 'Right column', count: 0 });
    const needed = estimateRequestTokens(req.system, req.tools, req.items);
    const env = await open(f, [() => finish('Done.')], { capabilities: { ...caps, contextWindowTokens: needed + 1023 } });
    const { result } = await env.run(text, ctx);
    expect(result?.error).toBeUndefined();
    const sent = editorContext(env.adapter.requests[0]).selection.node;
    expect(sent).not.toHaveProperty('slotInfo');
    expect(sent.slots.left).toHaveLength(2);
    expect(sent.props.slotInfo).toBe('The author’s own words');
    // No summary is left on it or on anything inside it.
    expect(JSON.stringify(sent)).not.toContain('"count"');
  });

  it('sends the page without its slots, words and all, when that is what fits a known window', async () => {
    const f = slotted();
    // Enough sections that the glance without slots is over half the budget: halving it would lose their words.
    f.state = applyOperations(
      f.state,
      Array.from({ length: 8 }, () => ({
        type: 'node.insert' as const,
        owner: { kind: 'page' as const, id: f.home },
        index: 2,
        componentId: 'features.grid',
        props: { heading: 'A long heading that fills the line it is shown on, and then some' }
      }))
    ).state;
    expect(JSON.stringify(pageGlance(f.state, f.home, 4096, 1, false), null, 1).length).toBeGreaterThan(2048);
    const caps = { contextWindowKnown: true, maxOutputTokens: 2000 } as const;
    // Long enough that the window below still gives the glance its full 4096 characters: only the fit decides.
    const text = `Tidy this page. ${'Keep the tone warm, the copy short and every heading plain. '.repeat(1800)}`;
    const ctx = { pageId: f.home, pageTitle: 'Home', scope: 'page' as const };
    const roomy = await open(f, [() => finish('Done.')], { capabilities: { ...caps, contextWindowTokens: 60_000 } });
    await roomy.run(text, ctx);
    const req = roomy.adapter.requests[0];
    expect(editorContext(req).currentPage.sections[0].slotInfo).toBeDefined();
    const needed = estimateRequestTokens(req.system, req.tools, req.items);
    expect(pageGlanceChars(needed + 1023)).toBe(4096);
    const env = await open(f, [() => finish('Done.')], { capabilities: { ...caps, contextWindowTokens: needed + 1023 } });
    const { result } = await env.run(text, ctx);
    expect(result?.error).toBeUndefined();
    const sent = editorContext(env.adapter.requests[0]).currentPage;
    expect(sent).toStrictEqual(pageGlance(f.state, f.home, 4096, 1, false));
    expect(sent.sections.some((x: Glanced) => x.text)).toBe(true);
  });
});

describe('clarification questions', () => {
  /** Wait until the run is waiting on its `n`th question, and return that message's questions. */
  const asked = async (env: Awaited<ReturnType<typeof setup>>, n: number) => {
    const pending = () =>
      [...env.events].reverse().find((e) => e.message?.questions?.length === n && !e.message.questions[n - 1].answered)?.message?.questions;
    for (let i = 0; i < 300 && !pending(); i++) await new Promise((res) => setTimeout(res, 10));
    expect(pending()).toBeDefined();
    return pending()!;
  };
  const runIdOf = (env: Awaited<ReturnType<typeof setup>>) => env.events.find((e) => e.runId)!.runId;
  /** The conversation as saved on disk, once the finished request's write has landed. */
  const saved = async (env: Awaited<ReturnType<typeof setup>>, check: (c: Conversation) => boolean) => {
    const file = join(env.session.local('sessions', 'chat'), `${env.orch.conversation!.id}.json`);
    for (let i = 0; i < 200; i++) {
      try {
        const c = JSON.parse(readFileSync(file, 'utf8')) as Conversation;
        if (check(c)) return c;
      } catch {
        /* not written yet */
      }
      await new Promise((res) => setTimeout(res, 10));
    }
    throw new Error('The conversation was not saved.');
  };
  const audience = { question: 'Who is the Contact page mainly for?', choices: ['New clients', 'Existing clients', 'Both equally'] };
  const tone = { question: 'Which tone should it take?', choices: ['Warm and friendly', 'Calm and understated', 'Direct and brisk'] };
  const extra = { question: 'Should the headline mention the studio name?', choices: ['Yes', 'No'] };

  it('keeps every question and answer of a turn in order, saves them, and gives them to the next request (#22)', async () => {
    const env = await setup([
      () => [call('q1', 'request_clarification', audience)],
      () => [call('q2', 'request_clarification', tone)],
      () => finish('Headline idea: "Talk to us, whenever suits you."'),
      () => finish('Here is a shorter one.')
    ]);
    const pending = env.run('Interview me about the Contact page, then suggest a headline in chat only');
    const first = await asked(env, 1);
    expect(env.orch.answer(runIdOf(env), first[0].id!, 'Both equally')).toBe(true);
    const second = await asked(env, 2);
    // The first exchange is still on the turn while the second question waits.
    expect(second[0]).toMatchObject({ text: audience.question, choices: audience.choices, answered: 'Both equally' });
    expect(second[1]).toMatchObject({ text: tone.question, choices: tone.choices });
    expect(second[1].id).not.toBe(second[0].id);
    // Typed answers are trimmed.
    expect(env.orch.answer(runIdOf(env), second[1].id!, '  Calm and understated\n')).toBe(true);
    const { result } = await pending;
    // A consultation in chat changes nothing.
    expect(result?.status).toBe('no-changes');
    expect(result?.summary).toContain('Talk to us');
    const turn = env.orch.conversation!.messages.find((m) => m.role === 'assistant')!;
    expect(turn.questions?.map((q) => [q.text, q.answered])).toEqual([
      [audience.question, 'Both equally'],
      [tone.question, 'Calm and understated']
    ]);
    // Steps say what was asked rather than repeating "Waiting for your answer".
    expect(turn.activities?.filter((a) => a.tool === 'request_clarification').map((a) => [a.status, a.label])).toEqual([
      ['done', `Asked: ${audience.question}`],
      ['done', `Asked: ${tone.question}`]
    ]);

    // Reopening the thread shows both exchanges: they are in the saved transcript, IDs and all.
    const onDisk = await saved(env, (c) => !!c.messages.find((m) => m.role === 'assistant')?.result);
    expect(onDisk.messages.find((m) => m.role === 'assistant')?.questions).toEqual(turn.questions);

    // The next request in the thread hears each question and answer in the order they were said, then the reply.
    const before = env.adapter.requests.length;
    await env.run('Make it shorter');
    const items = env.adapter.requests[before].items;
    expect(items.slice(0, -1).map((i) => [i.kind, i.kind === 'tool_result' ? '' : i.text])).toEqual([
      ['user', 'Interview me about the Contact page, then suggest a headline in chat only'],
      ['assistant', `${audience.question}\nChoices: New clients | Existing clients | Both equally`],
      ['user', 'Both equally'],
      ['assistant', `${tone.question}\nChoices: Warm and friendly | Calm and understated | Direct and brisk`],
      ['user', 'Calm and understated'],
      ['assistant', 'Headline idea: "Talk to us, whenever suits you."']
    ]);
  });

  it('keeps the answered exchanges when the request is stopped during a later question (#22)', async () => {
    const env = await setup([
      () => [call('q1', 'request_clarification', audience)],
      () => [call('q2', 'request_clarification', tone)],
      () => [call('q3', 'request_clarification', extra)],
      () => finish('Noted.')
    ]);
    const pending = env.run('Interview me about the Contact page');
    const q1 = (await asked(env, 1))[0];
    env.orch.answer(runIdOf(env), q1.id!, 'New clients');
    const q2 = (await asked(env, 2))[1];
    env.orch.answer(runIdOf(env), q2.id!, 'Warm and friendly');
    const third = (await asked(env, 3))[2];
    env.orch.stop();
    // Stop settles the question: the run is stopping, never back to working, and a late answer is refused.
    expect(env.orch.answer(runIdOf(env), third.id!, 'Yes')).toBe(false);
    const { result } = await pending;
    expect(result?.status).toBe('cancelled');
    const statuses = env.events.filter((e) => e.kind === 'status').map((e) => e.status);
    expect(statuses).toContain('stopping');
    expect(statuses.slice(statuses.indexOf('stopping'))).not.toContain('running');
    const turn = env.orch.conversation!.messages.find((m) => m.role === 'assistant')!;
    expect(turn.questions?.map((q) => q.text)).toEqual([audience.question, tone.question, extra.question]);
    expect(turn.questions?.map((q) => q.answered)).toEqual(['New clients', 'Warm and friendly', undefined]);
    expect(env.orch.answer(runIdOf(env), third.id!, 'Yes')).toBe(false);
    expect(turn.questions?.[2].answered).toBeUndefined();

    // The next request hears the two answers, and that the third question was never answered.
    const before = env.adapter.requests.length;
    await env.run('Never mind, just suggest a headline');
    const history = env.adapter.requests[before].items.slice(0, -1);
    expect(history.map((i) => i.kind)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    expect(history.at(-1)).toMatchObject({
      kind: 'assistant',
      text: expect.stringContaining(`I asked "${extra.question}", but the request ended before it was answered.`)
    });
  });

  it('refuses an answer meant for an earlier question, or a blank one (#22)', async () => {
    const env = await setup([
      () => [call('q1', 'request_clarification', audience)],
      () => [call('q2', 'request_clarification', tone)],
      () => finish('Done.')
    ]);
    const pending = env.run('Interview me');
    const first = (await asked(env, 1))[0];
    expect(env.orch.answer(runIdOf(env), first.id!, '   ')).toBe(false);
    expect(env.orch.answer('run_other', first.id!, 'New clients')).toBe(false);
    expect(env.orch.answer(runIdOf(env), first.id!, 'New clients')).toBe(true);
    // A double click: the second answer for the same question is refused at once.
    expect(env.orch.answer(runIdOf(env), first.id!, 'New clients')).toBe(false);
    // A second click on the first question's choice lands while the second question waits.
    const second = (await asked(env, 2))[1];
    expect(env.orch.answer(runIdOf(env), first.id!, 'Existing clients')).toBe(false);
    expect(env.orch.conversation!.messages.find((m) => m.role === 'assistant')!.questions!.map((q) => q.answered)).toEqual([
      'New clients',
      undefined
    ]);
    expect(env.orch.answer(runIdOf(env), second.id!, 'Direct and brisk')).toBe(true);
    expect((await pending).result?.status).toBe('no-changes');
  });

  it('offers choices with a line on what each entails, and answers with the label alone (#2537)', async () => {
    const structure = {
      question: 'How should the case studies be set up?',
      choices: [
        { label: 'A Collection', description: 'One shared template; each case study is an entry you fill in.' },
        { label: '  Separate pages  ', description: '  Each page laid out on its own, edited one by one.  ' },
        'Not sure yet'
      ]
    };
    let result: { answer?: string } | undefined;
    const env = await setup([
      () => [call('q1', 'request_clarification', structure)],
      (req) => {
        const last = req.items.at(-1);
        result = last?.kind === 'tool_result' && last.callId === 'q1' ? (JSON.parse(last.content) as { answer?: string }) : undefined;
        return finish('A collection it is.');
      },
      () => finish('Sure.')
    ]);
    const pending = env.run('Help me plan the case studies section');
    const [q] = await asked(env, 1);
    // The labels are what the buttons say and send; each line sits beside its own label, none where a choice has none.
    expect(q.choices).toEqual(['A Collection', 'Separate pages', 'Not sure yet']);
    expect(q.choiceDescriptions).toEqual([
      'One shared template; each case study is an entry you fill in.',
      'Each page laid out on its own, edited one by one.',
      null
    ]);
    expect(env.orch.answer(runIdOf(env), q.id!, 'A Collection')).toBe(true);
    expect((await pending).result?.status).toBe('no-changes');
    // The model hears the concise label, and the thread records it.
    expect(result?.answer).toBe('A Collection');
    const turn = env.orch.conversation!.messages.find((m) => m.role === 'assistant')!;
    expect(turn.questions?.[0]).toMatchObject({ answered: 'A Collection', choiceDescriptions: q.choiceDescriptions });
    // The next request hears each choice with what it entails, so a follow-up can weigh them again.
    const before = env.adapter.requests.length;
    await env.run('Why that one?');
    const items = env.adapter.requests[before].items;
    expect(items.map((i) => (i.kind === 'tool_result' ? '' : i.text))).toContain(
      `${structure.question}\nChoices: A Collection (One shared template; each case study is an entry you fill in.) | Separate pages (Each page laid out on its own, edited one by one.) | Not sure yet`
    );
  });

  it('keeps label-only choices free of descriptions (#2537)', async () => {
    const env = await setup([
      () => [call('q1', 'request_clarification', { question: 'Desktop or mobile?', choices: ['Desktop', 'Mobile'] })],
      () => finish('Done.')
    ]);
    const pending = env.run('Ask me which to check');
    const [q] = await asked(env, 1);
    expect(q.choices).toEqual(['Desktop', 'Mobile']);
    expect(q).not.toHaveProperty('choiceDescriptions');
    env.orch.answer(runIdOf(env), q.id!, 'Mobile');
    await pending;
  });

  it.each([
    [
      'labels that differ only in case or spacing',
      [{ label: 'Use pages', description: 'One page each.' }, 'use  pages '],
      'Two choices are both "use pages"'
    ],
    ['a blank label', ['Pages', { label: '  ', description: 'Nothing to pick.' }], 'A choice has no label']
  ])('refuses %s, before asking (#2537)', async (_label, choices, message) => {
    let error = '';
    const env = await setup([
      () => [call('q1', 'request_clarification', { question: 'Which layout?', choices })],
      (req) => {
        const last = req.items.at(-1);
        error = last?.kind === 'tool_result' ? last.content : '';
        return finish('Asked again.');
      }
    ]);
    await env.run('Ask me about the layout');
    expect(JSON.parse(error).error).toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining(message) });
    expect(env.events.some((e) => e.message?.questions?.length)).toBe(false);
  });

  it('asks before an edit and makes the change the answer points to (#22)', async () => {
    const env = await setup([
      () => [call('q1', 'request_clarification', { question: 'Which colour should the brand use?', choices: ['Navy', 'Forest green'] })],
      (req) => {
        // The question tool's result carries the answer.
        const last = req.items.at(-1);
        const answer =
          last?.kind === 'tool_result' && last.callId === 'q1' ? (JSON.parse(last.content) as { answer?: string }).answer : undefined;
        return [
          call('e1', 'apply_operations', {
            expectedRevision: 0,
            operations: [{ type: 'token.set', tokenId: 'color.brand', value: answer === 'Forest green' ? '#1f5130' : '#000080' }]
          })
        ];
      },
      () => finish('Changed the brand colour to forest green.')
    ]);
    const pending = env.run('Ask me which colour to use for the brand, then change it');
    const q = (await asked(env, 1))[0];
    env.orch.answer(runIdOf(env), q.id!, 'Forest green');
    const { result } = await pending;
    expect(result?.status).toBe('completed');
    expect(env.session.state.tokens.overrides['color.brand']).toBe('#1f5130');
    const turn = env.orch.conversation!.messages.find((m) => m.role === 'assistant')!;
    expect(turn.questions).toMatchObject([{ text: 'Which colour should the brand use?', answered: 'Forest green' }]);
  });

  it('leaves out malformed stored questions instead of failing the next request, and refuses answers while idle (#22)', async () => {
    const env = await setup([() => finish('Sure.'), () => finish('Again.')]);
    expect((env.orch.answer as (...a: unknown[]) => boolean)()).toBe(false);
    const dir = env.session.local('sessions', 'chat');
    mkdirSync(dir, { recursive: true });
    const broken = {
      id: 'c_broken1',
      title: 'Broken',
      createdAt: '2026-01-01T00:00:00.000Z',
      messages: [
        { id: 'm_u', role: 'user', text: 'Ask me', time: '2026-01-01T00:00:00.000Z' },
        {
          id: 'm_a',
          role: 'assistant',
          text: 'Done.',
          time: '2026-01-01T00:00:01.000Z',
          questions: [
            { text: 'No choices stored?', answered: 'Fine' },
            { text: '', choices: [], answered: 'Blank' },
            null,
            { text: 'Long?', choices: ['A', 7, null], answered: 'x'.repeat(5000) }
          ]
        }
      ]
    };
    writeFileSync(join(dir, 'c_broken1.json'), JSON.stringify(broken));
    await env.orch.openConversation('c_broken1');
    const { result } = await env.run('Carry on');
    expect(result?.status).toBe('no-changes');
    // A very long answer is replayed in part.
    expect(env.adapter.requests[0].items.slice(0, -1).map((i) => (i.kind === 'tool_result' ? '' : i.text))).toEqual([
      'Ask me',
      'No choices stored?',
      'Fine',
      'Long?\nChoices: A',
      `${'x'.repeat(4000)}…`,
      'Done.'
    ]);
    // The run released the project: another request starts normally.
    expect((await env.run('And again')).result?.status).toBe('no-changes');
  });

  it('tells the assistant to ask with choices when the user wants to be interviewed or to choose (#22)', async () => {
    const env = await setup([() => finish('Done.')]);
    await env.run('Interview me about the Contact page');
    const { system, tools } = env.adapter.requests[0];
    expect(system).toMatch(/interview them[^.]*request_clarification/);
    expect(system).toContain('one question per call, its options as choices');
    expect(system).toContain('Wait for each answer before asking the next question');
    expect(system).toContain('reply in chat and change nothing');
    expect(tools.find((t) => t.name === 'request_clarification')?.description).toMatch(/interview/);
  });
});
