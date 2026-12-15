/** Components and library images from Chat, driven through the scripted agent harness (helpers/agent-harness.ts). */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AiEvent, type ChatContext } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import type { CanonicalModelRequest } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { LIMITS } from '@agent/orchestrator';
import { copiesCode, imageRef, libraryImage, REBUILD_TOOLS, toolsForRun } from '@agent/tools';
import { authorityFor, canEditContracts, checkAuthority, type Authority } from '@agent/scope';
import { type EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { displayName } from '@engine/tree';
import { catalogueIndex } from '@agent/context';
import { applyOperations, assetUsages } from '@pipeline/apply';
import { tableOccurrences } from '@generator/table-content';
import { styleToCss, validateStyleValue } from '@shared/styles';
import { ICONS } from '@shared/icons';
import { validateState } from '@pipeline/validate';
import { managedStarter } from './fixtures/agent-designs';
import { GRID_REBUILD, HERO_REBUILD, SPLIT_REBUILD } from './fixtures/rebuild-designs';
import { loadReleaseAs, writeReviewedRelease } from './fixtures/reviewed-release';
import { restorePacks } from './fixtures/packs';
import { catalogueComponent, listThemes, registerPacks } from '@catalogue/index';
import { rebuildRefusal } from '@engine/theme-rebuild';
import { installComponent } from '@engine/install';
import { versionsOf } from '@shared/component-lineage';
import { setup, call, calls, dirs, finish, type Turn, type SetupOptions, useTempDirs } from './helpers/agent-harness';

useTempDirs();

describe('library images in the chat (#12)', () => {
  /** Five different imports with the same name and size, and a font: only the asset ID tells the photos apart. */
  const photo = (id: string, file: string, extra: { description?: string; altSuggestion?: string } = {}) => ({
    id,
    name: 'hero',
    file: `static/assets/${file}.jpg`,
    mime: 'image/jpeg',
    bytes: 1000,
    width: 1536,
    height: 1024,
    hash: id,
    kind: 'image' as const,
    createdAt: '2026-01-01T00:00:00Z',
    ...extra
  });
  const first = photo('a_yca1j3rh', 'hero-1a2b3c4d', {
    description: 'Reading nook by the window',
    altSuggestion: 'An armchair by a sunny window'
  });
  const second = photo('a_hodln13r', 'hero-5e6f7a8b');
  const third = photo('a_third001', 'hero-9a0b1c2d');
  const fourth = photo('a_fourth01', 'hero-3e4f5a6b');
  const fifth = photo('a_fifth001', 'hero-7c8d9e0f');
  const font = {
    id: 'a_brandfont',
    name: 'Display 400',
    file: 'static/assets/brand-sans-1a2b.woff2',
    mime: 'font/woff2',
    bytes: 1000,
    hash: 'f',
    kind: 'font' as const,
    createdAt: '2026-01-01T00:00:00Z',
    font: { family: 'Brand Sans', weight: '400', style: 'normal' as const }
  };
  /** The font goes in first, so a search lists it before the images. */
  const withLibrary = async (env: Awaited<ReturnType<typeof setup>>) => {
    const r = await env.session.apply(
      { operations: [font, first, second, third, fourth, fifth].map((asset) => ({ type: 'asset.add' as const, asset })) },
      { label: 'Import', source: 'user' }
    );
    expect(r.ok).toBe(true);
  };
  const waiting = async (env: Awaited<ReturnType<typeof setup>>) => {
    const q = () =>
      [...env.events]
        .reverse()
        .find((e) => e.message?.questions?.length && e.message.questions.at(-1)!.answered === undefined)
        ?.message?.questions?.at(-1);
    for (let i = 0; i < 300 && !q(); i++) await new Promise((res) => setTimeout(res, 10));
    expect(q()).toBeDefined();
    return q()!;
  };
  const runIdOf = (env: Awaited<ReturnType<typeof setup>>) => env.events.find((e) => e.runId)!.runId;
  const settle = async (env: Awaited<ReturnType<typeof setup>>) => {
    await env.idle();
  };
  const heroImage = (s: ProjectState) => {
    const home = s.pages[s.site.homePageId];
    const hero = home.nodes[home.rootIds[0]] as { props: Record<string, unknown> };
    return hero.props.image as { assetId: string | null } | undefined;
  };
  const toolResult = (req: CanonicalModelRequest, id: string) => {
    const item = req.items.find((i) => i.kind === 'tool_result' && i.callId === id) as { content: string } | undefined;
    return item ? JSON.parse(item.content) : undefined;
  };
  const textOf = (i: CanonicalModelRequest['items'][number]) => (i.kind === 'tool_result' ? '' : i.text);
  const editorContext = (req: CanonicalModelRequest) =>
    JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(textOf(req.items.at(-1)!))![1]);
  const base = (env: Awaited<ReturnType<typeof setup>>): ChatContext => ({
    pageId: env.session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  });

  it('offers same-named photos by asset ID and uses the one the author picks, live and when replayed', async () => {
    const env = await setup([
      () => [
        call('q1', 'request_clarification', {
          question: 'Which photo should the Home hero use?',
          assetIds: [first.id, second.id, third.id, first.id],
          choices: ['Keep the current one']
        })
      ],
      (req) => {
        // The answer names the exact image, so the edit can use it.
        const answer = toolResult(req, 'q1')?.answer as string;
        const assetId = /assetId: ([\w-]+)/.exec(answer)?.[1] ?? null;
        const home = env.session.state.pages[env.session.state.site.homePageId];
        return [
          call('e1', 'apply_operations', {
            expectedRevision: env.session.revision,
            operations: [
              {
                type: 'instance.setProp',
                owner: { kind: 'page', id: home.id },
                nodeId: home.rootIds[0],
                prop: 'image',
                value: { assetId, alt: 'Hero photo' }
              }
            ]
          })
        ];
      },
      () => finish('Set the hero photo.'),
      () => finish('Noted.')
    ]);
    await withLibrary(env);
    const pending = env.run('Change the Home hero photo and ask me which one to use');
    const q = await waiting(env);
    // Each image is offered once, in order, by its ID and name; the text choice stays.
    expect(q.images).toEqual([
      { assetId: first.id, name: 'hero' },
      { assetId: second.id, name: 'hero' },
      { assetId: third.id, name: 'hero' }
    ]);
    expect(q.choices).toEqual(['Keep the current one']);
    // The middle one: neither the first nor the last offered.
    expect(env.orch.answer(runIdOf(env), q.id!, { assetId: second.id })).toBe(true);
    const { result } = await pending;
    expect(result?.status).toBe('completed');
    expect(heroImage(env.session.state)?.assetId).toBe(second.id);
    expect(toolResult(env.adapter.requests[1], 'q1')).toEqual({
      ok: true,
      revision: 1,
      answer: `I chose the image "hero" (assetId: ${second.id}).`
    });
    const turn = env.orch.conversation!.messages.find((m) => m.role === 'assistant')!;
    expect(turn.questions?.[0]).toMatchObject({ answered: 'hero', answeredAssetId: second.id });

    // The next request hears which images were offered and which one was chosen, by ID, in the order they were said.
    const before = env.adapter.requests.length;
    await env.run('Thanks');
    const items = env.adapter.requests[before].items;
    expect(items.slice(0, 3).map((i) => [i.kind, textOf(i)])).toEqual([
      ['user', 'Change the Home hero photo and ask me which one to use'],
      [
        'assistant',
        `Which photo should the Home hero use?\nChoices: image "hero" (assetId: ${first.id}) | image "hero" (assetId: ${second.id}) | image "hero" (assetId: ${third.id}) | Keep the current one`
      ],
      ['user', `I chose the image "hero" (assetId: ${second.id}).`]
    ]);
  });

  it('takes the author’s own library image as the answer, one the question did not offer (#1968)', async () => {
    const env = await setup([
      () => [call('q1', 'request_clarification', { question: 'Which photo shows Mateo?', assetIds: [first.id, second.id] })],
      () => finish('Used your photo.'),
      () => [call('q2', 'request_clarification', { question: 'Any photo for the footer?', choices: ['No'] })],
      () => finish('Noted.'),
      () => finish('Ok.')
    ]);
    await withLibrary(env);
    const pending = env.run('Feature Mateo and ask me which photo');
    const q = await waiting(env);
    // The third photo was never offered: the author found it in Assets, or added it just now.
    expect(env.orch.answer(runIdOf(env), q.id!, { assetId: third.id })).toBe(true);
    await pending;
    // Told it is the author's own, with what it needs to use it: it may have been added after the request read the library.
    expect(toolResult(env.adapter.requests[1], 'q1')).toEqual({
      ok: true,
      revision: 1,
      answer: `I chose the image "hero" (assetId: ${third.id}). It is my own, not one you offered. It is 1536×1024 pixels.`
    });
    const asked = env.orch.conversation!.messages.find((m) => m.role === 'assistant')!.questions![0];
    expect(asked).toMatchObject({ answered: 'hero', answeredAssetId: third.id, answeredImage: { assetId: third.id, name: 'hero' } });

    // A question offering no pictures at all takes one too.
    const footerRun = env.run('Ask me about the footer');
    const footerQ = () => [...env.events].reverse().find((e) => e.message?.questions?.some((x) => x.text === 'Any photo for the footer?'));
    for (let i = 0; i < 300 && !footerQ(); i++) await new Promise((res) => setTimeout(res, 10));
    const ev = footerQ()!;
    expect(env.orch.answer(ev.runId!, ev.message!.questions!.at(-1)!.id!, { assetId: first.id })).toBe(true);
    await footerRun;
    const footer = env.orch.conversation!.messages.filter((m) => m.role === 'assistant')[1].questions![0];
    expect(footer).toMatchObject({ answeredAssetId: first.id, answeredImage: { assetId: first.id, name: 'hero' } });

    // Replayed, the offer lists only what was offered, and the answer names the author's own image by its ID.
    const before = env.adapter.requests.length;
    await env.run('Thanks');
    const said = env.adapter.requests[before].items.map((i) => [i.kind, textOf(i)]);
    expect(said).toContainEqual([
      'assistant',
      `Which photo shows Mateo?\nChoices: image "hero" (assetId: ${first.id}) | image "hero" (assetId: ${second.id})`
    ]);
    expect(said).toContainEqual(['user', `I chose the image "hero" (assetId: ${third.id}).`]);
    expect(said).toContainEqual(['user', `I chose the image "hero" (assetId: ${first.id}).`]);
  });

  it('refuses a picture not in the library, one removed since, or a malformed answer, and keeps waiting', async () => {
    const env = await setup([
      () => [call('q1', 'request_clarification', { question: 'Which photo?', assetIds: [first.id, second.id] })],
      () => finish('Done.')
    ]);
    await withLibrary(env);
    const pending = env.run('Ask me which photo to use');
    const q = await waiting(env);
    const answer = env.orch.answer.bind(env.orch) as (...a: unknown[]) => boolean;
    expect(answer(runIdOf(env), q.id!, { assetId: 'a_brandfont' })).toBe(false);
    expect(answer(runIdOf(env), q.id!, { assetId: 'a_notoffered' })).toBe(false);
    expect(answer(runIdOf(env), q.id!, { id: first.id })).toBe(false);
    expect(answer(runIdOf(env), q.id!, null)).toBe(false);
    expect(answer(runIdOf(env), q.id!, 42)).toBe(false);
    // Removed after it was offered (the author cannot edit while the AI works, so it lands inside the run): it can no
    // longer be chosen.
    const removed = await env.session.apply(
      { operations: [{ type: 'asset.remove', assetId: first.id }] },
      { label: 'Remove', source: 'ai', runId: runIdOf(env), history: false }
    );
    expect(removed.ok, JSON.stringify(removed.error)).toBe(true);
    expect(answer(runIdOf(env), q.id!, { assetId: first.id })).toBe(false);
    expect(env.orch.conversation!.messages.find((m) => m.role === 'assistant')!.questions![0].answered).toBeUndefined();
    expect(env.adapter.requests).toHaveLength(1);
    // A typed answer that looks like an ID is still the author's own words.
    expect(answer(runIdOf(env), q.id!, first.id)).toBe(true);
    expect(answer(runIdOf(env), q.id!, { assetId: second.id })).toBe(false);
    await pending;
    // At the revision the removal moved the project to while the question waited.
    expect(toolResult(env.adapter.requests[1], 'q1')).toEqual({ ok: true, revision: 2, answer: first.id });
    const asked = env.orch.conversation!.messages.find((m) => m.role === 'assistant')!.questions![0];
    expect(asked).toMatchObject({ answered: first.id });
    expect(asked.answeredAssetId).toBeUndefined();
  });

  it('never asks with a picture that is not in the library, too many pictures, or a scope question', async () => {
    const env = await setup([
      () => [call('q1', 'request_clarification', { question: 'Which?', assetIds: [first.id, 'a_missing'] })],
      () => [call('q2', 'request_clarification', { question: 'Which?', assetIds: [font.id] })],
      () => [call('q3', 'request_clarification', { question: 'Change more?', assetIds: [first.id], widenScope: true })],
      () => [call('q4', 'request_clarification', { question: 'Which?', assetIds: [first.id, second.id, third.id, fourth.id, fifth.id] })],
      () => finish('Could not ask.')
    ]);
    await withLibrary(env);
    const { result } = await env.run('Ask me which photo');
    expect(result?.status).toBe('no-changes');
    expect(env.events.some((e) => e.status === 'awaiting-input')).toBe(false);
    expect(toolResult(env.adapter.requests[1], 'q1')).toMatchObject({
      error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('"a_missing"') }
    });
    expect(toolResult(env.adapter.requests[2], 'q2')).toMatchObject({
      error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining(`"${font.id}"`) }
    });
    expect(toolResult(env.adapter.requests[3], 'q3')).toMatchObject({
      error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('widenScope') }
    });
    expect(JSON.stringify(toolResult(env.adapter.requests[4], 'q4'))).toMatch(/assetIds/);
    expect(env.adapter.requests[4].items.at(-1)).toMatchObject({ kind: 'tool_result', isError: true });
  });

  it('names the pictures a stopped question offered when the conversation goes on', async () => {
    const env = await setup([
      () => [call('q1', 'request_clarification', { question: 'Which photo?', assetIds: [first.id, second.id] })],
      () => finish('Using the second.')
    ]);
    await withLibrary(env);
    const pending = env.run('Ask me which photo to use');
    await waiting(env);
    env.orch.stop();
    await pending;
    await env.run('Use the second one you showed me');
    const replayed = env.adapter.requests.at(-1)!.items.slice(0, -1).map(textOf).join('\n');
    expect(replayed).toContain(
      `I asked "Which photo?", but the request ended before it was answered. It offered image "hero" (assetId: ${first.id}), image "hero" (assetId: ${second.id}).`
    );
  });

  it('sends the attached images by ID and their text, never their files, and keeps them with the request', async () => {
    const env = await setup([() => finish('Using them.'), () => finish('Again.'), () => finish('Plain.')]);
    await withLibrary(env);
    expect((await env.orch.send('Use these photos in the hero', { ...base(env), assetIds: [second.id, first.id] })).ok).toBe(true);
    await settle(env);
    const sent = textOf(env.adapter.requests[0].items.at(-1)!);
    // In the order attached, by name and asset ID alone (#679): what the library says about them is search_assets' to read.
    expect(editorContext(env.adapter.requests[0]).attachedImages).toEqual([
      { assetId: second.id, name: 'hero' },
      { assetId: first.id, name: 'hero' }
    ]);
    expect(sent).not.toMatch(/static\/assets|\.jpg|data:image/);
    const user = env.orch.conversation!.messages.find((m) => m.role === 'user')!;
    expect(user.context?.assetIds).toEqual([second.id, first.id]);
    expect(user.images).toEqual([
      { assetId: second.id, name: 'hero' },
      { assetId: first.id, name: 'hero' }
    ]);
    // A later request hears which images the earlier one attached.
    await env.run('And the about page?');
    expect(env.adapter.requests[1].items[0]).toMatchObject({
      kind: 'user',
      text: `Use these photos in the hero\n(Attached image "hero" (assetId: ${second.id}), image "hero" (assetId: ${first.id}))`
    });
    expect(editorContext(env.adapter.requests[1]).attachedImages).toBeUndefined();
    // An empty list sends as before: nothing attached.
    expect((await env.orch.send('Hello', { ...base(env), assetIds: [] })).ok).toBe(true);
    await settle(env);
    expect(editorContext(env.adapter.requests[2]).attachedImages).toBeUndefined();
    const hello = env.orch.conversation!.messages.filter((m) => m.role === 'user').at(-1)!;
    expect(hello.context?.assetIds).toBeUndefined();
    expect(hello.images).toBeUndefined();
  });

  it('refuses a message whose images are missing, repeated, too many or malformed, before it joins the conversation', async () => {
    const env = await setup([() => finish('Sure.')]);
    await withLibrary(env);
    const refused = async (assetIds: unknown, message: RegExp) => {
      const r = await env.orch.send('Use this', { ...base(env), assetIds } as ChatContext);
      expect(r.ok, JSON.stringify(assetIds)).toBe(false);
      expect(r.message, JSON.stringify(assetIds)).toMatch(message);
    };
    await refused(['a_missing'], /no longer in Assets/);
    await refused([first.id, first.id], /attached twice/);
    await refused([first.id, second.id, third.id, fourth.id, fifth.id], /up to 4 images and documents/);
    // A document counts toward the four as an image does.
    expect(
      (
        await env.session.apply(
          {
            operations: [
              {
                type: 'asset.add',
                asset: {
                  id: 'a_guide2026',
                  name: 'Guide',
                  file: 'static/assets/guide.pdf',
                  mime: 'application/pdf',
                  bytes: 1,
                  hash: 'g',
                  kind: 'document',
                  createdAt: '2026-01-01T00:00:00Z'
                }
              }
            ]
          },
          { label: 'Import', source: 'user' }
        )
      ).ok
    ).toBe(true);
    await refused([first.id, second.id, third.id, fourth.id, 'a_guide2026'], /up to 4 images and documents/);
    await refused('a_yca1j3rh', /could not be read/);
    await refused([7], /could not be read/);
    // A message that cannot be read at all.
    expect((await (env.orch.send as (...a: unknown[]) => Promise<{ ok: boolean }>).call(env.orch, 'Hi', undefined)).ok).toBe(false);
    expect((await (env.orch.send as (...a: unknown[]) => Promise<{ ok: boolean }>).call(env.orch, ['Hi'], base(env))).ok).toBe(false);
    expect((await (env.orch.send as (...a: unknown[]) => Promise<{ ok: boolean }>).call(env.orch, 'Hi', [base(env)])).ok).toBe(false);
    // A selection that names no element would start a run that cannot say what it may change.
    expect((await env.orch.send('Hi', { ...base(env), selection: {} as never })).ok).toBe(false);
    expect(
      (
        await env.orch.send('Hi', {
          ...base(env),
          selection: { owner: { kind: 'page', id: 'pg_x' }, instancePath: [7], nodeId: 'n' } as never
        })
      ).ok
    ).toBe(false);
    expect(env.orch.busy).toBe(false);
    expect(env.orch.conversation?.messages ?? []).toHaveLength(0);
    expect(env.adapter.requests).toHaveLength(0);
    // Four images is a full message.
    expect((await env.orch.send('Use these', { ...base(env), assetIds: [first.id, second.id, third.id, fourth.id] })).ok).toBe(true);
    await settle(env);
    expect(env.orch.conversation!.messages[0].context?.assetIds).toEqual([first.id, second.id, third.id, fourth.id]);
  });

  it('never replays anything but text from a saved request', async () => {
    const env = await setup([() => finish('Sure.')]);
    const dir = env.session.local('sessions', 'chat');
    mkdirSync(dir, { recursive: true });
    const broken = {
      id: 'c_pixels1',
      title: 'Broken',
      createdAt: '2026-01-01T00:00:00.000Z',
      messages: [
        {
          id: 'm_u',
          role: 'user',
          text: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }],
          time: '2026-01-01T00:00:00.000Z',
          images: [{ assetId: 7 }]
        },
        { id: 'm_a', role: 'assistant', text: 'Done.', time: '2026-01-01T00:00:01.000Z' }
      ]
    };
    writeFileSync(join(dir, 'c_pixels1.json'), JSON.stringify(broken));
    await env.orch.openConversation('c_pixels1');
    await env.run('Carry on');
    expect(JSON.stringify(env.adapter.requests[0].items)).not.toContain('data:image');
    expect(env.adapter.requests[0].items.slice(0, -1).map((i) => [i.kind, textOf(i)])).toEqual([['assistant', 'Done.']]);
  });

  it('continues a saved request whose text cannot be read without failing the work', async () => {
    const env = await setup([
      () => [
        call('e1', 'apply_operations', {
          expectedRevision: env.session.revision,
          operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#1f5130' }]
        })
      ],
      () => finish('Done.')
    ]);
    const dir = env.session.local('sessions', 'chat');
    mkdirSync(dir, { recursive: true });
    const saved = {
      id: 'c_unread1',
      title: 'Unfinished',
      createdAt: '2026-01-01T00:00:00.000Z',
      messages: [
        { id: 'm_u', role: 'user', text: ['Add pages'], time: '2026-01-01T00:00:00.000Z' },
        {
          id: 'm_a',
          role: 'assistant',
          text: '',
          time: '2026-01-01T00:00:01.000Z',
          result: { status: 'partial', summary: 'Partly done.', changes: [], validation: [], canUndo: false, incomplete: true }
        }
      ]
    };
    writeFileSync(join(dir, 'c_unread1.json'), JSON.stringify(saved));
    await env.orch.openConversation('c_unread1');
    const { result } = await env.run('Continue');
    expect(result?.status).toBe('completed');
    expect(env.session.state.tokens.overrides['color.brand']).toBe('#1f5130');
  });

  it('lists the uploaded fonts beside the images when the assistant searches the library, before the limit (#2021)', async () => {
    const env = await setup([
      () => [call('s1', 'search_assets', { limit: 2 })],
      () => [call('s2', 'search_assets', { query: 'brand sans' })],
      () => [call('s3', 'search_assets', { limit: 50 })],
      () => finish('Found them.')
    ]);
    await withLibrary(env);
    await env.run('What do I have?');
    const listed = toolResult(env.adapter.requests[1], 's1');
    // Images first: a library of many faces never crowds them out of the limit.
    expect(listed.assets.map((a: { assetId: string }) => a.assetId)).toEqual([first.id, second.id]);
    const fonts = toolResult(env.adapter.requests[3], 's3');
    expect(fonts.assets.find((a: { kind: string }) => a.kind === 'font')).toEqual({
      kind: 'font',
      assetId: font.id,
      name: 'Display 400',
      family: 'Brand Sans',
      weight: '400',
      style: 'normal',
      uses: 0
    });
    expect(fonts.note).toContain('family name');
    // A font is found by its family, and by nothing an image carries.
    expect(toolResult(env.adapter.requests[2], 's2').assets.map((a: { assetId: string }) => a.assetId)).toEqual([font.id]);
  });

  it('lists downloadable documents beside images, by kind, file name and format (#1924)', async () => {
    const guide = {
      id: 'a_guide2026',
      name: 'Exhibitor guide',
      file: 'static/assets/exhibitor-guide-1a2b.pdf',
      mime: 'application/pdf',
      bytes: 1000,
      hash: 'g',
      kind: 'document' as const,
      originalName: 'Guide 2026.pdf',
      createdAt: '2026-01-01T00:00:00Z'
    };
    const prices = {
      id: 'a_prices01',
      name: 'Prices',
      file: 'static/assets/prices-3c4d.xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes: 1000,
      hash: 'p',
      kind: 'document' as const,
      createdAt: '2026-01-01T00:00:00Z'
    };
    const env = await setup([
      () => [call('s1', 'search_assets', {})],
      () => [call('s2', 'search_assets', { query: 'guide 2026' })],
      () => [call('s3', 'search_assets', { query: 'spreadsheet' })],
      () => finish('Found them.')
    ]);
    const r = await env.session.apply(
      { operations: [font, guide, first, prices].map((asset) => ({ type: 'asset.add' as const, asset })) },
      { label: 'Import', source: 'user' }
    );
    expect(r.ok).toBe(true);
    await env.run('Which files can I link to?');
    const all = toolResult(env.adapter.requests[1], 's1');
    expect(all.assets).toEqual([
      { kind: 'document', assetId: guide.id, name: 'Exhibitor guide', originalName: 'Guide 2026.pdf', format: 'PDF', uses: 0 },
      {
        kind: 'image',
        assetId: first.id,
        name: 'hero',
        width: 1536,
        height: 1024,
        description: 'Reading nook by the window',
        altSuggestion: 'An armchair by a sunny window',
        uses: 0
      },
      { kind: 'document', assetId: prices.id, name: 'Prices', format: 'Excel spreadsheet', uses: 0 },
      { kind: 'font', assetId: font.id, name: 'Display 400', family: 'Brand Sans', weight: '400', style: 'normal', uses: 0 }
    ]);
    expect(all.note).toContain('{ type: "document", target: assetId }');
    // The name of the file it was added from finds it, and so does what kind of document it is.
    expect(toolResult(env.adapter.requests[2], 's2').assets.map((a: { assetId: string }) => a.assetId)).toEqual([guide.id]);
    expect(toolResult(env.adapter.requests[3], 's3').assets.map((a: { assetId: string }) => a.assetId)).toEqual([prices.id]);
  });

  it("counts each asset's uses across the project and lists only the unused ones on request (#2022)", async () => {
    const env = await setup([
      () => [call('s1', 'search_assets', {})],
      () => [call('s2', 'search_assets', { unusedOnly: true, limit: 1 })],
      () => finish('Found them.')
    ]);
    await withLibrary(env);
    const shared = await env.session.apply(
      { operations: [{ type: 'site.update', socialImage: first.id }] },
      { label: 'Share', source: 'user' }
    );
    expect(shared.ok).toBe(true);
    const counts = assetUsages(env.session.state);
    await env.run('Which images are unused?');
    const all = toolResult(env.adapter.requests[1], 's1').assets as Array<{ assetId: string; uses: number }>;
    for (const a of all) expect(a.uses).toBe(counts[a.assetId] ?? 0);
    expect(counts[first.id]).toBeGreaterThan(0);
    expect(all.find((a) => a.assetId === first.id)!.uses).toBe(counts[first.id]);
    const unused = toolResult(env.adapter.requests[2], 's2').assets as Array<{ assetId: string; uses: number }>;
    expect(unused).toHaveLength(1);
    expect(unused.every((a) => a.uses === 0)).toBe(true);
    // The unused ones past the limit are counted, not silently dropped.
    expect(toolResult(env.adapter.requests[2], 's2').note).toMatch(/\d+ more matched beyond the limit/);
  });

  it('lists as many whole assets as fit one result, and says how many more matched (#1924)', async () => {
    const docs = Array.from({ length: 50 }, (_, i) => {
      // As long as a name may be (200 characters), and the file it came from as long again.
      const name = `${String(i).padStart(2, '0')} ${'Exhibitor information pack for the annual trade fair '.repeat(4)}`.slice(0, 196);
      return {
        id: `a_doc${String(i).padStart(4, '0')}`,
        name,
        file: `static/assets/doc-${i}.pdf`,
        mime: 'application/pdf',
        bytes: 1000,
        hash: `d${i}`,
        kind: 'document' as const,
        originalName: `${name}.pdf`,
        createdAt: '2026-01-01T00:00:00Z'
      };
    });
    const env = await setup([() => [call('s1', 'search_assets', { limit: 50 })], () => finish('Found them.')]);
    const imported = await env.session.apply(
      { operations: docs.map((asset) => ({ type: 'asset.add' as const, asset })) },
      { label: 'Import', source: 'user' }
    );
    expect(imported.ok, JSON.stringify(imported).slice(0, 300)).toBe(true);
    await env.run('Which documents do I have?');
    const found = toolResult(env.adapter.requests[1], 's1');
    expect(Array.isArray(found.assets)).toBe(true);
    expect(found.assets.length).toBeGreaterThan(0);
    expect(found.assets.length).toBeLessThan(50);
    for (const a of found.assets) expect(Object.keys(a).sort()).toEqual(['assetId', 'format', 'kind', 'name', 'originalName', 'uses']);
    expect(found.note).toContain(`${50 - found.assets.length} more matched but did not fit`);
  });

  it('attaches a downloadable document to a message by name, format and ID, and names it again later (#1924)', async () => {
    const guide = {
      id: 'a_guide2026',
      name: 'Exhibitor guide',
      file: 'static/assets/exhibitor-guide-1a2b.pdf',
      mime: 'application/pdf',
      bytes: 1000,
      hash: 'g',
      kind: 'document' as const,
      originalName: 'Guide 2026.pdf',
      createdAt: '2026-01-01T00:00:00Z'
    };
    const env = await setup([() => finish('Ready to link it.'), () => finish('Again.')]);
    await withLibrary(env);
    expect((await env.session.apply({ operations: [{ type: 'asset.add', asset: guide }] }, { label: 'Import', source: 'user' })).ok).toBe(
      true
    );
    expect((await env.orch.send('Link the hero button to this', { ...base(env), assetIds: [guide.id, first.id] })).ok).toBe(true);
    await settle(env);
    expect(editorContext(env.adapter.requests[0]).attachedImages).toEqual([
      { assetId: guide.id, name: 'Exhibitor guide', kind: 'document', format: 'PDF' },
      { assetId: first.id, name: 'hero' }
    ]);
    const user = env.orch.conversation!.messages.find((m) => m.role === 'user')!;
    expect(user.images).toEqual([
      { assetId: guide.id, name: 'Exhibitor guide', kind: 'document', format: 'PDF' },
      { assetId: first.id, name: 'hero' }
    ]);
    await env.run('And the footer?');
    expect(env.adapter.requests[1].items[0]).toMatchObject({
      kind: 'user',
      text: `Link the hero button to this\n(Attached document "Exhibitor guide" (PDF, assetId: ${guide.id}), image "hero" (assetId: ${first.id}))`
    });
    // A question's choices are pictures: a document is never offered as one.
    expect(libraryImage(env.session.state, guide.id)).toBeNull();
  });

  it('never takes a library record filed under another ID for that image', () => {
    const state = createStarterState('business', 'Test', false);
    state.assets.assets[first.id] = { ...second };
    state.assets.assets[second.id] = second;
    expect(libraryImage(state, first.id)).toBeNull();
    expect(libraryImage(state, second.id)).toBe(second);
    expect(libraryImage(state, 'constructor')).toBeNull();
    expect(libraryImage(state, '__proto__')).toBeNull();
    // A name that is not text still gives the image a readable one.
    state.assets.assets.a_numbered = { ...second, id: 'a_numbered', name: 42 as never };
    expect(imageRef(libraryImage(state, 'a_numbered')!)).toEqual({ assetId: 'a_numbered', name: 'Untitled image' });
  });

  describe('alt text of a photo the author picks by sight (#3967)', () => {
    const lastSaid = (req: CanonicalModelRequest) => (req.items.at(-1) as { text?: string }).text ?? '';
    const heroAlt = (s: ProjectState) => (heroImage(s) as { alt?: string } | undefined)?.alt;
    /** The Home hero's photo set to the second import (no altSuggestion) with the alt text given. */
    const setHero = (env: Awaited<ReturnType<typeof setup>>, id: string, alt: string) => {
      const home = env.session.state.pages[env.session.state.site.homePageId];
      return [
        call(id, 'apply_operations', {
          expectedRevision: env.session.revision,
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: home.id },
              nodeId: home.rootIds[0],
              prop: 'image',
              value: { assetId: second.id, alt }
            }
          ]
        })
      ];
    };
    const issues = (result: { checks?: Array<{ status: string; text: string }> } | undefined) =>
      result?.checks?.filter((c) => c.status === 'issue').map((c) => c.text) ?? [];

    it.each([
      ['a large model', undefined],
      ['a small model', { toolCalling: 'constrained-json' as const }]
    ])(
      'tells %s editing the site, when it has room, to ask what a photo shows when nothing says, and a question nothing of it',
      async (_, capabilities) => {
        const env = await setup([() => finish('Done.'), () => finish('It shows a room.')], { capabilities });
        await withLibrary(env);
        await env.run('Put a photo in the Home hero');
        const edit = env.adapter.requests[0].system;
        // A small model's instructions have no room for the rule: the run's finish asks it, whatever the model (below).
        expect(edit.includes('ask them with request_clarification what it shows, with a choice to set it later')).toBe(!capabilities);
        expect(edit.includes("Never leave a photo's alt text blank without asking")).toBe(!capabilities);
        await env.run('What does the hero photo show?', { mode: 'ask' });
        expect(env.adapter.requests[1].system).not.toContain("Never leave a photo's alt text blank without asking");
      }
    );

    it('sends a run that left a picked photo without alt text back once to ask, and keeps the words the author gives', async () => {
      let nudge = '';
      let shown = '';
      const env = await setup([
        () => setHero(env, 'e1', ''),
        () => finish('Set the hero photo.'),
        (req) => {
          nudge = lastSaid(req);
          shown = env.events.filter((e) => e.kind === 'message').at(-1)?.message?.text ?? '';
          return [call('q1', 'request_clarification', { question: 'What does the hero photo show?', choices: ['Set it later'] })];
        },
        (req) => setHero(env, 'e2', toolResult(req, 'q1')?.answer as string),
        () => finish('Set the hero photo and its alt text.')
      ]);
      await withLibrary(env);
      const pending = env.run('Use the second hero photo in the Home hero');
      const q = await waiting(env);
      expect(env.orch.answer(runIdOf(env), q.id!, 'A sunlit kitchen with an oak table')).toBe(true);
      const { result } = await pending;
      const home = env.session.state.pages[env.session.state.site.homePageId];
      expect(nudge).toContain('Pictures this request placed have no alt text');
      expect(nudge).toContain(`Home: an image has no alt text. (page ${home.id}, node ${home.rootIds[0]}, prop image)`);
      expect(nudge).toContain('Otherwise ask the author with request_clarification what each shows');
      // The first answer is not shown as final while the model is sent back.
      expect(shown).toBe('');
      expect(result?.status).toBe('completed');
      expect(heroImage(env.session.state)?.assetId).toBe(second.id);
      expect(heroAlt(env.session.state)).toBe('A sunlit kitchen with an oak table');
      expect(issues(result)).toEqual([]);
    });

    it('names a photo the author leaves for later on the result, sending the run back only once', async () => {
      const env = await setup([
        () => setHero(env, 'e1', ''),
        () => finish('Set the hero photo.'),
        () => finish('Set the hero photo; its alt text still needs writing.')
      ]);
      await withLibrary(env);
      const { result } = await env.run('Use the second hero photo in the Home hero');
      expect(env.adapter.requests).toHaveLength(3);
      expect(lastSaid(env.adapter.requests[2])).toContain('Otherwise ask the author with request_clarification what each shows');
      expect(result?.status).toBe('completed');
      expect(result?.canUndo).toBe(true);
      expect(result?.summary).toBe('Set the hero photo; its alt text still needs writing.');
      expect(heroAlt(env.session.state)).toBe('');
      expect(issues(result)).toEqual(['Home: an image has no alt text. Add a few words saying what it shows.']);
    });

    it('asks about a blank photo put in place of another blank one', async () => {
      const env = await setup([
        () => setHero(env, 'e1', ''),
        () => finish('Set the hero photo.'),
        () => finish('Set the hero photo; its alt text still needs writing.')
      ]);
      await withLibrary(env);
      const home = env.session.state.pages[env.session.state.site.homePageId];
      const was = await env.session.apply(
        {
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: home.id },
              nodeId: home.rootIds[0],
              prop: 'image',
              value: { assetId: third.id, alt: '' }
            }
          ]
        },
        { label: 'Photo', source: 'user' }
      );
      expect(was.ok).toBe(true);
      expect(env.session.diagnostics().filter((d) => d.code === 'ALT_MISSING' && d.nodeId === home.rootIds[0])).toHaveLength(1);
      const { result } = await env.run('Use the second hero photo in the Home hero');
      // The same field, still blank, but another picture: the author picked it and was never asked.
      expect(env.adapter.requests).toHaveLength(3);
      expect(lastSaid(env.adapter.requests[2])).toContain('Pictures this request placed have no alt text');
      expect(heroImage(env.session.state)?.assetId).toBe(second.id);
      expect(issues(result)).toEqual(['Home: an image has no alt text. Add a few words saying what it shows.']);
    });

    it('leaves alone a photo that was already blank, and one placed with words', async () => {
      const env = await setup([() => setHero(env, 'e1', 'An oak kitchen'), () => finish('Set the hero photo.')]);
      await withLibrary(env);
      // A blank photo on another page, the author's own before the run: the run never names it.
      const about = Object.values(env.session.state.pages).find((p) => p.title === 'About')!;
      const imaged = Object.values(about.nodes).find((n) => n.kind === 'instance' && (n.props as Record<string, unknown>).image) as
        InstanceNode | undefined;
      expect(imaged).toBeDefined();
      const blank = await env.session.apply(
        {
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: about.id },
              nodeId: imaged!.id,
              prop: 'image',
              value: { assetId: third.id, alt: '' }
            }
          ]
        },
        { label: 'Photo', source: 'user' }
      );
      expect(blank.ok).toBe(true);
      expect(env.session.diagnostics().filter((d) => d.code === 'ALT_MISSING' && d.nodeId === imaged!.id)).toHaveLength(1);
      const { result } = await env.run('Use the second hero photo in the Home hero');
      expect(env.adapter.requests).toHaveLength(2);
      expect(result?.status).toBe('completed');
      expect(issues(result)).toEqual([]);
    });
  });
});

describe('Edit everywhere without Developer mode (#191)', () => {
  /** The operation types a request offered the model in apply_operations. */
  const offeredOps = (req: CanonicalModelRequest) => {
    const apply = req.tools.find((d) => d.name === 'apply_operations')?.parameters as
      | {
          properties: {
            operations: {
              items: {
                oneOf?: Array<{ properties: { type: { const: string } } }>;
                anyOf?: Array<{ properties: { type: { const: string } } }>;
              };
            };
          };
        }
      | undefined;
    return (apply?.properties.operations.items.oneOf ?? apply?.properties.operations.items.anyOf ?? []).map((v) => v.properties.type.const);
  };
  const lastTool = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);
  const contract = ['node.setBinding', 'component.setPropSchema', 'component.setPart', 'component.setVariant', 'component.setSlot'];

  /** "Edit everywhere" on the home hero: a project copy every placement uses, as the editor makes it. */
  async function editEverywhere(session: ProjectSession) {
    const home = session.state.pages[session.state.site.homePageId];
    const hero = home.nodes[home.rootIds[0]] as InstanceNode;
    const r = await session.apply(
      { operations: [{ type: 'component.fork', definitionId: hero.definitionId }] },
      { label: 'Edit everywhere', source: 'user' }
    );
    const id = (r.results![0] as { definitionId: string }).definitionId;
    return { id, owner: { kind: 'component' as const, id }, root: session.state.components[id].tree!.rootIds[0] };
  }

  async function waitForQuestion(events: AiEvent[]) {
    for (let i = 0; i < 300 && !events.some((e) => e.message?.questions); i++) await new Promise((res) => setTimeout(res, 10));
    return events.find((e) => e.message?.questions)!.message!.questions![0];
  }

  it('adds an editable element to the whole component from its overview, and nothing outside it', async () => {
    let def = { id: '', owner: { kind: 'component' as const, id: '' }, root: '' };
    let offered: string[] = [];
    let context = '';
    let outside: { error?: { code?: string; message?: string } } = {};
    let inserted: { error?: unknown; results?: Array<{ nodeId?: string }> } = {};
    let bound: { error?: unknown } = {};
    const env = await setup(
      [
        (req) => {
          offered = offeredOps(req);
          context = JSON.stringify(req.items.at(-1));
          // The page behind the component is not part of this request.
          const home = env.session.state.pages[env.session.state.site.homePageId];
          return [
            call('d0', 'apply_operations', {
              expectedRevision: 1,
              operations: [
                {
                  type: 'instance.setProp',
                  owner: { kind: 'page', id: home.id },
                  nodeId: home.rootIds[1],
                  prop: 'heading',
                  value: 'Changed'
                }
              ]
            })
          ];
        },
        (req) => {
          outside = lastTool(req);
          return [
            call('d1', 'apply_operations', {
              expectedRevision: 1,
              operations: [
                {
                  type: 'component.setPropSchema',
                  definitionId: def.id,
                  prop: 'tagline',
                  schema: { type: 'string', label: 'Tagline', default: 'Made by hand' }
                },
                // Inside the component's root, its one top-level node (#205).
                { type: 'node.insert', owner: def.owner, parentId: def.root, primitive: 'paragraph', text: 'Made by hand' }
              ]
            })
          ];
        },
        (req) => {
          inserted = lastTool(req);
          const nodeId = inserted.results?.find((x) => x?.nodeId)?.nodeId ?? 'missing';
          return [
            call('d2', 'apply_operations', {
              expectedRevision: 2,
              operations: [{ type: 'node.setBinding', owner: def.owner, nodeId, field: 'text', binding: { $prop: 'tagline' } }]
            })
          ];
        },
        (req) => {
          bound = lastTool(req);
          return finish('Added an editable tagline.');
        }
      ],
      { codeEnabled: false, managed: ['hero.split'] }
    );
    def = await editEverywhere(env.session);
    const page = structuredClone(env.session.state.pages[env.session.state.site.homePageId]);
    // What the composer sends while the component's overview is open: no selection, and the component.
    const { result } = await env.run('Add an editable tagline to this hero', {
      selection: null,
      selectionLabel: null,
      component: { id: def.id, name: 'Split hero' }
    });
    expect(offered).toEqual(expect.arrayContaining(contract));
    expect(context).toContain('editingComponent');
    expect(context).toContain(`only the Split hero component's own design (owner component:${def.id})`);
    expect(outside.error?.code).toBe('SCOPE_MISMATCH');
    expect(outside.error?.message).toMatch(/about the Split hero component, edited everywhere/);
    expect(inserted.error).toBeUndefined();
    expect(bound.error).toBeUndefined();
    expect(result?.status).toBe('completed');
    const after = env.session.state.components[def.id];
    expect(after.properties.tagline).toMatchObject({ type: 'string', label: 'Tagline' });
    expect(after.tree!.rootIds).toEqual([def.root]);
    const taglineId = inserted.results!.find((x) => x?.nodeId)!.nodeId!;
    expect(after.tree!.nodes[def.root]).toMatchObject({ children: expect.arrayContaining([taglineId]) });
    const tagline = after.tree!.nodes[taglineId];
    expect(JSON.stringify(tagline)).toContain('"$prop":"tagline"');
    // Nothing on the page behind the component changed.
    expect(env.session.state.pages[env.session.state.site.homePageId]).toEqual(page);
  });

  it("names a design tool's element in the component the run edits, never by its ID (#1929)", async () => {
    let def = { id: '', owner: { kind: 'component' as const, id: '' }, root: '' };
    const env = await setup(
      [() => [call('d1', 'edit_definition_node', { nodeId: def.root, content: { tag: 'section' } })], () => finish('Done.')],
      { codeEnabled: false, managed: ['hero.split'] }
    );
    def = await editEverywhere(env.session);
    await env.run('Make this hero a section', { selection: null, selectionLabel: null, component: { id: def.id, name: 'Split hero' } });
    const design = env.session.state.components[def.id];
    const step = [...env.events]
      .reverse()
      .find((e) => e.kind === 'message' && e.message?.activities?.length)
      ?.message?.activities?.find((a) => a.tool === 'edit_definition_node');
    expect(step?.label).toBe(
      `Editing "${displayName(env.session.state, design.tree!.nodes[def.root], design)}" in the ${design.name} component`
    );
  });

  it('refuses a request about a component the project no longer has', async () => {
    const env = await setup([() => finish('Done.')], { codeEnabled: false, managed: ['hero.split'] });
    const r = await env.orch.send('Add a tagline', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      component: { id: 'proj.gone', name: 'Old hero' },
      viewport: 1280
    });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/Old hero is no longer in the site/) });
    const def = await editEverywhere(env.session);
    // A selection sent with a component is one of that component's own nodes.
    const home = env.session.state.pages[env.session.state.site.homePageId];
    const onPage = await env.orch.send('Add a tagline', {
      pageId: home.id,
      pageTitle: 'Home',
      selection: { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: home.rootIds[0] },
      selectionLabel: 'Hero',
      component: { id: def.id, name: 'Split hero' },
      viewport: 1280
    });
    expect(onPage.ok).toBe(false);
    const gone = await env.orch.send('Add a tagline', {
      pageId: home.id,
      pageTitle: 'Home',
      selection: { owner: def.owner, instancePath: [], nodeId: 'n_gone' },
      selectionLabel: 'Tagline',
      component: { id: def.id, name: 'Split hero' },
      viewport: 1280
    });
    expect(gone).toMatchObject({ ok: false, message: expect.stringMatching(/Tagline is no longer in Split hero/) });
    const malformed = await env.orch.send('Add a tagline', {
      pageId: home.id,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      component: { id: def.id, name: 7 } as unknown as { id: string; name: string },
      viewport: 1280
    });
    expect(malformed).toMatchObject({ ok: false, message: expect.stringMatching(/could not be read/) });
    // A node of another component's design, sent as if it were inside this one.
    const banner = (home.nodes[home.rootIds.at(-1)!] as InstanceNode).definitionId;
    const other = (
      await env.session.apply(
        { operations: [{ type: 'component.fork', definitionId: banner }] },
        { label: 'Edit everywhere', source: 'user' }
      )
    ).results?.[0] as { definitionId: string };
    const elsewhere = await env.orch.send('Add a tagline', {
      pageId: home.id,
      pageTitle: 'Home',
      selection: { owner: { kind: 'component', id: other.definitionId }, instancePath: [], nodeId: 'root' },
      selectionLabel: 'Banner',
      component: { id: def.id, name: 'Split hero' },
      viewport: 1280
    });
    expect(elsewhere).toMatchObject({ ok: false, message: expect.stringMatching(/could not be read/) });
    // A theme's original is changed only through its project copy.
    const theme = await env.orch.send('Add a tagline', {
      pageId: home.id,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      component: { id: banner, name: 'Banner' },
      viewport: 1280
    });
    expect(theme).toMatchObject({ ok: false, message: expect.stringMatching(/Banner is no longer in the site/) });
  });

  it('keeps contract operations after the author widens an Edit everywhere request', async () => {
    let def = { id: '', owner: { kind: 'component' as const, id: '' }, root: '' };
    const offered: string[][] = [];
    let applied: { error?: unknown } = {};
    const env = await setup(
      [
        (req) => {
          offered.push(offeredOps(req));
          return [call('w1', 'request_clarification', { question: 'This also changes every placement. Go ahead?', widenScope: true })];
        },
        (req) => {
          offered.push(offeredOps(req));
          return [
            call('w2', 'apply_operations', {
              expectedRevision: 1,
              operations: [
                {
                  type: 'component.setPropSchema',
                  definitionId: def.id,
                  prop: 'heading',
                  schema: { type: 'string', label: 'Title', default: 'Hello' }
                }
              ]
            })
          ];
        },
        (req) => {
          applied = lastTool(req);
          return finish('Renamed the heading field.');
        }
      ],
      { codeEnabled: false, managed: ['hero.split'] }
    );
    def = await editEverywhere(env.session);
    const r = await env.orch.send('Rename the heading field to Title', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: { owner: def.owner, instancePath: [], nodeId: 'heading' },
      selectionLabel: 'Heading',
      viewport: 1280
    });
    const q = await waitForQuestion(env.events);
    expect(q.choices[0]).toMatch(/Yes, allow/);
    expect(env.orch.answer(r.runId!, q.id!, q.choices[0])).toBe(true);
    await env.idle();
    expect(offered[0]).toEqual(expect.arrayContaining(contract));
    expect(offered[1]).toEqual(expect.arrayContaining(contract));
    expect(applied.error).toBeUndefined();
    expect(env.session.state.components[def.id].properties.heading).toMatchObject({ label: 'Title' });
  });

  it('limits a whole-component request to that component, all of its top-level nodes and its contract', () => {
    const base = managedStarter();
    const homeId = base.site.homePageId;
    const hero = base.pages[homeId].nodes[base.pages[homeId].rootIds[0]] as InstanceNode;
    const forked = applyOperations(base, [{ type: 'component.fork', definitionId: hero.definitionId }]);
    const id = (forked.results[0] as { definitionId: string }).definitionId;
    // A second top-level node, as a design from an older version can have (an insert without a parent no longer makes
    // one, #205); the request's reach still covers every top-level node.
    const state = structuredClone(forked.state);
    state.components[id].tree!.nodes.n_second = { id: 'n_second', kind: 'text', tag: 'p', text: 'Second' };
    state.components[id].tree!.rootIds.push('n_second');
    const def = state.components[id];
    const [root, second] = def.tree!.rootIds;
    const owner = { kind: 'component' as const, id };
    const authority = authorityFor(null, null, { id, name: 'Split hero' });
    expect(authority).toEqual({ kind: 'component', definitionId: id, label: 'Split hero' });
    // A selection inside the component still narrows the request to it.
    expect(authorityFor({ owner, instancePath: [], nodeId: 'heading' }, 'Heading', { id, name: 'Split hero' })).toMatchObject({
      kind: 'selection',
      nodeId: 'heading'
    });
    const allow = (op: unknown) => expect(checkAuthority(state, [op as EditOperation], authority)).toBeNull();
    const deny = (op: unknown) => expect(checkAuthority(state, [op as EditOperation], authority)).toMatch(/outside|changes more than/);
    allow({ type: 'node.setStyle', owner, nodeId: second, scope: 'base', style: 'color', value: '#000' });
    allow({ type: 'node.insert', owner, parentId: null, primitive: 'paragraph' });
    allow({ type: 'node.insert', owner, parentId: 'content', primitive: 'paragraph' });
    allow({ type: 'node.move', owner, nodeId: 'eyebrow', parentId: null, index: 1 });
    allow({ type: 'node.move', owner, nodeId: second, parentId: 'content', index: 0 });
    allow({ type: 'node.remove', owner, nodeId: second });
    // The first top-level node is the root every placement and variant styles: it stays first.
    const keepsRoot = (op: unknown) => expect(checkAuthority(state, [op as EditOperation], authority)).toMatch(/keep it first/);
    keepsRoot({ type: 'node.move', owner, nodeId: second, parentId: null, index: 0 });
    keepsRoot({ type: 'node.move', owner, nodeId: root, parentId: null, index: 1 });
    keepsRoot({ type: 'node.move', owner, nodeId: root, parentId: 'content', index: 0 });
    keepsRoot({ type: 'node.insert', owner, parentId: null, index: 0, primitive: 'paragraph' });
    keepsRoot({ type: 'node.remove', owner, nodeId: root });
    // A design without its one root (as this one is) is put right with a container that goes first and holds the old
    // first root: those two steps are allowed, and nothing else changes what comes first (#205).
    allow({ type: 'node.insert', owner, parentId: null, index: 0, primitive: 'container' });
    allow({ type: 'node.move', owner, nodeId: root, parentId: second, index: 0 });
    keepsRoot({ type: 'node.insert', owner, parentId: null, index: 0, primitive: 'heading' });
    // A placement inside the design becoming a component of its own adds to the site's components.
    const nested = applyOperations(state, [{ type: 'node.insert', owner, parentId: 'content', componentId: 'cta.banner' }]);
    const placed = (nested.results[0] as { nodeId: string }).nodeId;
    expect(checkAuthority(nested.state, [{ type: 'component.makeUnique', owner, nodeId: placed } as EditOperation], authority)).toMatch(
      /adds a new component/
    );
    expect(checkAuthority(nested.state, [{ type: 'component.convertToCode', owner, nodeId: placed } as EditOperation], authority)).toMatch(
      /adds a new component/
    );
    allow({ type: 'node.duplicate', owner, nodeId: root });
    allow({ type: 'node.setBinding', owner, nodeId: 'eyebrow', field: 'text', binding: { $prop: 'tagline' } });
    // Its existing contract is what editing a component everywhere changes.
    allow({ type: 'component.setPropSchema', definitionId: id, prop: 'heading', schema: { type: 'string', label: 'Title', default: '' } });
    allow({ type: 'component.removePropSchema', definitionId: id, prop: 'eyebrow' });
    allow({ type: 'component.setPropDefault', definitionId: id, prop: 'heading', value: 'Hello' });
    allow({ type: 'component.setPart', definitionId: id, partId: 'eyebrowText', nodeId: 'eyebrow', label: 'Eyebrow' });
    allow({ type: 'component.removePart', definitionId: id, partId: 'root' });
    allow({ type: 'component.setVariant', definitionId: id, axis: 'density', variant: 'quiet', label: 'Quiet', makeDefault: true });
    allow({ type: 'component.setSlot', definitionId: id, slot: 'extra', label: 'Extra' });
    // A copy of anything may land in the design, never outside it.
    const from = { kind: 'page' as const, id: homeId };
    allow({ type: 'node.copy', owner: from, nodeId: base.pages[homeId].rootIds[1], toOwner: owner, parentId: 'content' });
    deny({ type: 'node.copy', owner, nodeId: 'heading', toOwner: from, parentId: null });
    deny({ type: 'node.copy', owner: from, nodeId: base.pages[homeId].rootIds[1], toOwner: owner, parentId: 'n_nothere' });
    deny({ type: 'node.move', owner, nodeId: 'eyebrow', parentId: 'n_nothere', index: 0 });
    // Nothing else: the page behind it, another component, site styles, or the component's name and library entry.
    deny({ type: 'instance.setProp', owner: { kind: 'page', id: homeId }, nodeId: hero.id, prop: 'heading', value: 'x' });
    deny({ type: 'node.insert', owner: { kind: 'page', id: homeId }, parentId: null, primitive: 'paragraph' });
    deny({ type: 'node.setStyle', owner, nodeId: 'n_nothere', scope: 'base', style: 'color', value: '#000' });
    deny({ type: 'node.insert', owner, parentId: 'n_nothere', primitive: 'paragraph' });
    deny({
      type: 'component.setPropSchema',
      definitionId: 'foundation.cta.banner',
      prop: 'x',
      schema: { type: 'string', label: 'X', default: '' }
    });
    deny({
      type: 'node.setBinding',
      owner: { kind: 'component', id: 'foundation.cta.banner' },
      nodeId: 'root',
      field: 'text',
      binding: { $prop: 'x' }
    });
    deny({ type: 'token.set', tokenId: 'color.brand', value: '#000080' });
    deny({ type: 'component.rename', definitionId: id, name: 'Other' });
    deny({ type: 'page.create', title: 'New' });
    // The component has gone (its copy was undone): nothing may change.
    expect(
      checkAuthority(
        base,
        [{ type: 'node.setStyle', owner, nodeId: 'heading', scope: 'base', style: 'color', value: '#000' } as unknown as EditOperation],
        authority
      )
    ).toMatch(/no longer in the site/);
    // Removing a slot whose placeholder is the root would make the next node the root.
    // (A design from an older version: a slot can no longer be inserted at the top level, #205.)
    const slotFirst = applyOperations(state, [{ type: 'component.setSlot', definitionId: id, slot: 'lead', label: 'Lead' }]).state;
    slotFirst.components[id].tree!.nodes.n_lead = { id: 'n_lead', kind: 'slot', slot: 'lead' };
    slotFirst.components[id].tree!.rootIds.unshift('n_lead');
    expect(checkAuthority(slotFirst, [{ type: 'component.removeSlot', definitionId: id, slot: 'lead' }], authority)).toMatch(
      /keep it first/
    );
    // A selection inside the design cannot make a placement in it a component of its own either.
    const inner: Authority = { kind: 'selection', owner, nodeId: placed, label: 'Banner' };
    expect(checkAuthority(nested.state, [{ type: 'component.makeUnique', owner, nodeId: placed } as EditOperation], inner)).toMatch(
      /adds a new component/
    );
    expect(checkAuthority(nested.state, [{ type: 'component.convertToCode', owner, nodeId: placed } as EditOperation], inner)).toMatch(
      /adds a new component/
    );
    // An element selected inside it that has gone limits nothing, not even an addition to the contract.
    const stale: Authority = { kind: 'selection', owner, nodeId: 'n_gone', label: 'Tagline' };
    expect(
      checkAuthority(
        state,
        [{ type: 'component.setPropSchema', definitionId: id, prop: 'extra', schema: { type: 'string', label: 'Extra', default: '' } }],
        stale
      )
    ).toMatch(/no longer exists/);
  });

  it('treats copying a code component as code, as the editor does', () => {
    const state = managedStarter();
    const homeId = state.site.homePageId;
    const hero = state.pages[homeId].nodes[state.pages[homeId].rootIds[0]] as InstanceNode;
    const code = structuredClone(state) as ProjectState;
    (code.components[hero.definitionId] as { kind: string }).kind = 'code';
    const unique = { type: 'component.makeUnique', owner: { kind: 'page', id: homeId }, nodeId: hero.id } as EditOperation;
    const duplicate = { type: 'component.duplicate', definitionId: hero.definitionId } as EditOperation;
    expect(copiesCode(code, unique)).toBe(true);
    expect(copiesCode(code, duplicate)).toBe(true);
    expect(copiesCode(state, unique)).toBe(false);
    expect(copiesCode(state, duplicate)).toBe(false);
    expect(
      copiesCode(state, { type: 'component.convertToCode', owner: { kind: 'page', id: homeId }, nodeId: hero.id } as EditOperation)
    ).toBe(true);
  });

  it('decides contract operations by what the run may change, never by Developer mode', () => {
    expect(canEditContracts({ kind: 'site' })).toBe(true);
    expect(canEditContracts({ kind: 'component', definitionId: 'proj.x', label: 'X' })).toBe(true);
    expect(canEditContracts({ kind: 'selection', owner: { kind: 'component', id: 'proj.x' }, nodeId: 'a', label: 'A' })).toBe(true);
    expect(canEditContracts({ kind: 'selection', owner: { kind: 'page', id: 'p' }, nodeId: 'a', label: 'A' })).toBe(false);
  });

  it('gives a small model its definition tools for a component everywhere, and the general tools once it is widened', () => {
    const state = managedStarter();
    const small = { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_000 };
    const names = (r: { tools: Array<{ name: string }> }) => r.tools.map((t) => t.name);
    const hero = (state.pages[state.site.homePageId].nodes[state.pages[state.site.homePageId].rootIds[0]] as InstanceNode).definitionId;
    // What the orchestrator passes while the run is limited to the component's design (#360).
    const component = toolsForRun({
      state,
      selection: null,
      capabilities: small,
      codeEnabled: false,
      definitionOps: true,
      definition: true,
      definitionTarget: { definitionId: hero }
    });
    expect(component).toMatchObject({ mode: 'definition', focused: true });
    expect(names(component)).toEqual(
      expect.arrayContaining([
        'manage_component_prop',
        'bind_definition_field',
        'edit_definition_node',
        'style_definition_element',
        'add_definition_variant'
      ])
    );
    expect(names(component)).not.toContain('apply_operations');
    expect(names(component)).not.toContain('apply_source_patch');
    // Once the author lets it change more, the general tools, with every contract operation.
    const widened = toolsForRun({
      state,
      selection: null,
      capabilities: small,
      codeEnabled: false,
      definitionOps: true,
      definition: true,
      definitionTarget: null
    });
    expect(widened).toMatchObject({ mode: 'general', focused: false });
    expect(offeredOps({ tools: widened.tools } as CanonicalModelRequest)).toEqual(expect.arrayContaining(contract));
    expect(names(widened)).not.toContain('apply_source_patch');
    // An ordinary site request on a small model keeps the page and brand tools only.
    const site = toolsForRun({ state, selection: null, capabilities: small, codeEnabled: false, definitionOps: true });
    expect(site).toMatchObject({ mode: 'site', focused: true });
    expect(names(site)).not.toContain('apply_operations');
  });

  it('names the component when a whole-component request asks for more, and keeps to it on a no', async () => {
    let def = { id: '', owner: { kind: 'component' as const, id: '' }, root: '' };
    let kept = '';
    let refused: { error?: { code?: string } } = {};
    const env = await setup(
      [
        () => [call('w1', 'request_clarification', { question: 'The brand colour is a site style. Change it?', widenScope: true })],
        (req) => {
          kept = JSON.stringify(req.items.at(-1));
          return [
            call('w2', 'apply_operations', {
              expectedRevision: 1,
              operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#000080' }]
            })
          ];
        },
        (req) => {
          refused = lastTool(req);
          return finish('Kept it to the hero.');
        }
      ],
      { codeEnabled: false, managed: ['hero.split'] }
    );
    def = await editEverywhere(env.session);
    const r = await env.orch.send('Use navy for this hero and the brand', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      component: { id: def.id, name: 'Split hero' },
      viewport: 1280
    });
    const q = await waitForQuestion(env.events);
    expect(q.choices).toEqual(['Yes, allow changes beyond Split hero', 'No, only change Split hero']);
    expect(env.orch.answer(r.runId!, q.id!, q.choices[1])).toBe(true);
    await env.idle();
    expect(kept).toMatch(/Keep changes within the component/);
    expect(refused.error?.code).toBe('SCOPE_MISMATCH');
    expect(env.session.state.tokens.overrides['color.brand']).toBeUndefined();
  });

  it('offers contract operations to a whole-site request without Developer mode', async () => {
    let offered: string[] = [];
    const env = await setup(
      [
        (req) => {
          offered = offeredOps(req);
          return finish('Nothing to change.');
        }
      ],
      { codeEnabled: false }
    );
    await env.run('Make the hero tagline editable');
    expect(offered).toEqual(expect.arrayContaining(contract));
    // Code stays behind Developer mode.
    for (const op of ['component.createCode', 'component.updateSource', 'component.convertToCode']) expect(offered).not.toContain(op);
  });

  it('leaves contract operations out of a request about an element on a page, even in Developer mode', async () => {
    let offered: string[] = [];
    const env = await setup(
      [
        (req) => {
          offered = offeredOps(req);
          return finish('Nothing to change.');
        }
      ],
      { codeEnabled: true }
    );
    const home = env.session.state.pages[env.session.state.site.homePageId];
    await env.run('Make this bolder', {
      selection: { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: home.rootIds[0] },
      selectionLabel: 'Split hero'
    });
    expect(offered).toContain('node.setStyle');
    for (const op of contract) expect(offered).not.toContain(op);
  });

  it('keeps a small model able to edit the component after the author widens a whole-component request', async () => {
    let def = { id: '', owner: { kind: 'component' as const, id: '' }, root: '' };
    const tools: string[][] = [];
    const offered: string[][] = [];
    let applied: { error?: unknown } = {};
    const env = await setup(
      [
        (req) => {
          tools.push(req.tools.map((t) => t.name));
          offered.push(offeredOps(req));
          return [call('w1', 'request_clarification', { question: 'This needs the brand colour too. Go ahead?', widenScope: true })];
        },
        (req) => {
          tools.push(req.tools.map((t) => t.name));
          offered.push(offeredOps(req));
          return [
            call('w2', 'apply_operations', {
              expectedRevision: 1,
              operations: [
                { type: 'token.set', tokenId: 'color.brand', value: '#000080' },
                {
                  type: 'component.setPropSchema',
                  definitionId: def.id,
                  prop: 'tagline',
                  schema: { type: 'string', label: 'Tagline', default: '' }
                },
                { type: 'node.setBinding', owner: def.owner, nodeId: 'eyebrow', field: 'text', binding: { $prop: 'tagline' } }
              ]
            })
          ];
        },
        (req) => {
          applied = lastTool(req);
          return finish('Done.');
        }
      ],
      { codeEnabled: false, capabilities: { toolCalling: 'constrained-json' }, managed: ['hero.split'] }
    );
    def = await editEverywhere(env.session);
    const r = await env.orch.send('Bind the eyebrow to a new tagline field and use navy for the brand', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      component: { id: def.id, name: 'Split hero' },
      viewport: 1280
    });
    const q = await waitForQuestion(env.events);
    // The choice as the author sees it.
    expect(q.choices[0]).toBe('Yes, allow changes beyond Split hero');
    expect(env.orch.answer(r.runId!, q.id!, q.choices[0])).toBe(true);
    await env.idle();
    // Its definition tools before the author's yes (#360), and the general tools after it: a site request on this model
    // would get the page and brand tools only.
    expect(tools[0]).toEqual(expect.arrayContaining(['manage_component_prop', 'bind_definition_field', 'request_clarification']));
    expect(tools[0]).not.toContain('apply_operations');
    expect(tools[1]).toContain('apply_operations');
    expect(offered[1]).toEqual(expect.arrayContaining(contract));
    expect(applied.error).toBeUndefined();
    expect(env.session.state.tokens.overrides['color.brand']).toBe('#000080');
    expect(env.session.state.components[def.id].properties.tagline).toBeDefined();
    expect((env.session.state.components[def.id].tree!.nodes.eyebrow as { text?: unknown }).text).toEqual({ $prop: 'tagline' });
    // The model really was a small one: an ordinary site request on it gets no apply_operations.
    expect(
      toolsForRun({
        state: env.session.state,
        selection: null,
        capabilities: env.adapter.capabilities(),
        codeEnabled: false,
        definitionOps: true
      }).tools.map((t) => t.name)
    ).not.toContain('apply_operations');
  });

  it('states the runes contract once a widened request offers a small model component.createCode (#1113)', async () => {
    const seen: Array<{ code: boolean; contract: boolean }> = [];
    const note = (req: CanonicalModelRequest) =>
      seen.push({ code: offeredOps(req).includes('component.createCode'), contract: req.system.includes('Svelte 5 runes mode') });
    const env = await setup(
      [
        (req) => {
          note(req);
          return [call('w1', 'request_clarification', { question: 'This needs a new code component. Go ahead?', widenScope: true })];
        },
        (req) => {
          note(req);
          return finish('Done.');
        }
      ],
      { codeEnabled: true, capabilities: { toolCalling: 'constrained-json' }, managed: ['hero.split'] }
    );
    const def = await editEverywhere(env.session);
    const r = await env.orch.send('Add a countdown as a code component', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      component: { id: def.id, name: 'Split hero' },
      viewport: 1280
    });
    const q = await waitForQuestion(env.events);
    expect(env.orch.answer(r.runId!, q.id!, q.choices[0])).toBe(true);
    await env.idle();
    expect(seen).toEqual([
      { code: false, contract: false },
      { code: true, contract: true }
    ]);
  });
});

describe('building a new component from Create component (#172)', () => {
  const offeredOps = (req: CanonicalModelRequest) => {
    const apply = req.tools.find((d) => d.name === 'apply_operations')?.parameters as
      | {
          properties: {
            operations: {
              items: {
                oneOf?: Array<{ properties: Record<string, unknown> & { type: { const: string } } }>;
                anyOf?: Array<{ properties: Record<string, unknown> & { type: { const: string } } }>;
              };
            };
          };
        }
      | undefined;
    return apply?.properties.operations.items.oneOf ?? apply?.properties.operations.items.anyOf ?? [];
  };
  const lastTool = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);
  const task = { task: 'component' as const };

  it('builds a managed component from the designs already there, with properties, parts and a real variant, undone in one step', async () => {
    let made = { definitionId: '', rootNodeId: '' };
    let heading = '';
    let first: CanonicalModelRequest | null = null;
    let inspiration: { structure?: { nodes: unknown[] } } = {};
    const env = await setup(
      [
        (req) => {
          first = req;
          // Foundation's sections are code, so the design read for inspiration is a managed one the project holds.
          return [
            calls(
              ['s1', 'search_components', { query: 'service cards' }],
              ['s2', 'read_component', { componentId: 'features.grid', structure: true }]
            )
          ];
        },
        (req) => {
          inspiration = lastTool(req);
          return [
            call('a1', 'apply_operations', {
              expectedRevision: 0,
              operations: [{ type: 'component.create', name: 'Price tag', description: 'One plan and its price.' }]
            })
          ];
        },
        (req) => {
          made = lastTool(req).results[0];
          const owner = { kind: 'component', id: made.definitionId };
          return [
            call('a2', 'apply_operations', {
              expectedRevision: 1,
              operations: [
                { type: 'node.insert', owner, parentId: made.rootNodeId, primitive: 'heading', text: 'Starter' },
                {
                  type: 'component.setPropSchema',
                  definitionId: made.definitionId,
                  prop: 'plan',
                  schema: { type: 'string', label: 'Plan name', default: 'Starter' }
                }
              ]
            })
          ];
        },
        (req) => {
          heading = lastTool(req).results[0].nodeId;
          const owner = { kind: 'component', id: made.definitionId };
          return [
            call('a3', 'apply_operations', {
              expectedRevision: 2,
              operations: [
                { type: 'node.setBinding', owner, nodeId: heading, field: 'text', binding: { $prop: 'plan' } },
                {
                  type: 'component.setPart',
                  definitionId: made.definitionId,
                  partId: 'plan',
                  nodeId: heading,
                  label: 'Plan name',
                  styleControls: ['textStyle', 'color']
                },
                {
                  type: 'component.setVariant',
                  definitionId: made.definitionId,
                  axis: 'tone',
                  axisLabel: 'Tone',
                  variant: 'dark',
                  label: 'Dark'
                },
                {
                  type: 'node.setStyle',
                  owner,
                  nodeId: made.rootNodeId,
                  variant: 'dark',
                  axis: 'tone',
                  scope: 'base',
                  property: 'background',
                  value: { token: 'color.inverse' }
                }
              ]
            })
          ];
        },
        () => finish('Made Price tag: its plan name is a property, and it has a dark tone.')
      ],
      { codeEnabled: false, managed: ['features.grid'] }
    );
    const before = env.session.historyInfo().entries.length;
    const { runId, result } = await env.run('Create a component called "Price tag": one plan and its price.', task);
    expect(result?.status).toBe('completed');
    // The run was offered the operation, without the ID only the editor names, and told how to build with it.
    const create = offeredOps(first!).find((v) => v.properties.type.const === 'component.create');
    expect(create).toBeDefined();
    expect(create!.properties.definitionId).toBeUndefined();
    expect(first!.system).toContain('read_component with structure: true');
    expect(first!.tools.map((t) => t.name)).not.toContain('upsert_page_with_sections');
    expect(inspiration.structure?.nodes.length).toBeGreaterThan(5);

    const def = env.session.state.components[made.definitionId];
    expect(def).toMatchObject({ kind: 'managed', owner: 'project', name: 'Price tag' });
    expect(def.tree!.nodes[heading]).toMatchObject({ kind: 'text', text: { $prop: 'plan' } });
    expect(def.parts.plan.nodeId).toBe(heading);
    expect(def.variantAxes!.tone.options.dark.styles![made.rootNodeId].base!.background).toEqual({ token: 'color.inverse' });
    expect(result!.changes.map((c) => c.label).join(' ')).toContain('Created the component “Price tag”');

    expect(env.session.historyInfo().entries.length).toBe(before + 1);
    expect((await env.session.undoGroup(runId)).ok).toBe(true);
    expect(env.session.state.components[made.definitionId]).toBeUndefined();
  });

  it('refuses an ID the model names for a new component', async () => {
    let refused: { error?: { code: string; message: string } } = {};
    const env = await setup([
      () => [
        call('a1', 'apply_operations', {
          expectedRevision: 0,
          operations: [{ type: 'component.create', definitionId: 'proj.taken-abcde', name: 'Card' }]
        })
      ],
      (req) => {
        refused = lastTool(req);
        return finish('Could not make it.');
      }
    ]);
    await env.run('Create a component called "Card".', task);
    expect(refused.error?.message).toMatch(/does not take a definitionId/);
    expect(env.session.state.components['proj.taken-abcde']).toBeUndefined();
  });

  it('gives a small model only what building a component takes, also when told to continue, and leaves other small requests as they were', async () => {
    const seen: CanonicalModelRequest[] = [];
    const look = (req: CanonicalModelRequest) => {
      seen.push(req);
      return finish('Nothing yet.');
    };
    const env = await setup(
      Array.from({ length: 10 }, () => look),
      { codeEnabled: false, capabilities: { contextWindowTokens: 32000 } }
    );
    await env.run('Create a component called "Price tag".', task);
    const names = seen[0].tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'apply_operations',
      'inspect_component',
      'read_component',
      'read_page',
      'read_project',
      'request_clarification',
      'search_assets',
      'search_components',
      'upsert_managed_component',
      'validate_project'
    ]);
    const ops = offeredOps(seen[0]).map((v) => v.properties.type.const);
    expect(ops).toEqual(
      expect.arrayContaining([
        'component.create',
        'node.insert',
        'node.setBinding',
        'component.setPropSchema',
        'component.setVariant',
        'node.setStyle'
      ])
    );
    for (const op of ['page.create', 'token.set', 'instance.setProp', 'component.createCode']) expect(ops).not.toContain(op);
    expect(seen[0].system).toContain('You make reusable components');
    // "continue" typed into the chat carries on with the component, with what building one takes, also once the
    // request itself has left the history the model is shown.
    for (let i = 0; i < 7; i++) await env.run('continue');
    for (const req of seen.slice(1)) expect(req.tools.map((t) => t.name).sort()).toEqual(names);
    // The same request typed straight into the chat keeps the small site tools, with the one that builds a component
    // whole for the model to ask for (#3863).
    await env.run('Create a component called "Price tag".');
    expect(seen[8].tools.map((t) => t.name)).toContain('upsert_page_with_sections');
    expect(seen[8].tools.map((t) => t.name)).not.toContain('upsert_managed_component');
    expect(JSON.stringify(seen[8].tools.find((t) => t.name === 'request_tools')?.parameters)).toContain('"components"');
    expect(seen[8].tools.map((t) => t.name)).not.toContain('apply_operations');
  });

  it('builds a rich component and places it in one call without Developer mode, repairs a rejected one, and undoes it in one step (#359)', async () => {
    const tok = (token: string) => ({ token });
    const build = {
      name: 'Team cards',
      description: 'The people behind the studio.',
      properties: [
        { type: 'string', name: 'heading', label: 'Heading', default: 'Meet the team' },
        {
          type: 'list',
          name: 'people',
          label: 'People',
          itemLabel: 'Person',
          titleField: 'name',
          fields: [
            { type: 'string', name: 'name', label: 'Name', default: 'Name' },
            { type: 'string', name: 'role', label: 'Role', default: '' },
            { type: 'image', name: 'photo', label: 'Photo' }
          ],
          default: [
            {
              values: [
                { field: 'name', value: 'Ana Ruiz' },
                { field: 'role', value: 'Founder' }
              ]
            },
            {
              values: [
                { field: 'name', value: 'Sam Lee' },
                { field: 'role', value: 'Designer' }
              ]
            }
          ]
        }
      ],
      nodes: [
        {
          kind: 'element',
          id: 'root',
          tag: 'section',
          children: ['heading', 'grid'],
          styles: [{ property: 'paddingBlock', value: tok('space.section') }]
        },
        { kind: 'text', id: 'heading', tag: 'h2', text: { $prop: 'heading' } },
        {
          kind: 'element',
          id: 'grid',
          tag: 'ul',
          children: ['people'],
          styles: [
            { property: 'layout', value: 'grid' },
            { property: 'columns', value: 1 },
            { property: 'columns', value: 3, scope: 'desktop' }
          ]
        },
        { kind: 'repeat', id: 'people', list: 'people', children: ['card'] },
        {
          kind: 'element',
          id: 'card',
          tag: 'li',
          children: ['photo', 'name', 'role'],
          styles: [
            { property: 'layout', value: 'stack' },
            { property: 'gap', value: tok('space.xs') }
          ]
        },
        { kind: 'image', id: 'photo', image: { $item: 'photo' }, when: { $item: 'photo' } },
        { kind: 'text', id: 'name', tag: 'h3', text: { $item: 'title' } },
        { kind: 'text', id: 'role', tag: 'p', text: { $item: 'role' }, when: { $item: 'role' } }
      ],
      parts: [
        { id: 'card', nodeId: 'card', label: 'Card' },
        { id: 'photo', nodeId: 'photo', label: 'Photo' }
      ],
      variantAxes: [
        {
          name: 'tone',
          label: 'Tone',
          options: [
            { id: 'light', label: 'Light' },
            { id: 'dark', label: 'Dark', styles: [{ nodeId: 'root', property: 'background', value: tok('color.inverse') }] }
          ]
        }
      ],
      placeOnPage: { pageId: '/' }
    };
    const env = await setup(
      [
        () => [call('m1', 'upsert_managed_component', build)],
        () => [
          call('m2', 'upsert_managed_component', {
            name: 'Team cards',
            repair: true,
            nodes: [{ kind: 'text', id: 'name', tag: 'h3', text: { $item: 'name' } }]
          })
        ],
        () => finish('Made Team cards and put it at the end of the home page.')
      ],
      { codeEnabled: false }
    );
    const home = env.session.state.site.homePageId;
    const before = env.session.historyInfo().entries.length;
    const { runId, result } = await env.run(
      'Create a component called "Team cards" with a card per person and put it on the home page.',
      task
    );
    expect(result?.status).toBe('completed');
    const requests = env.adapter.requests;
    expect(requests).toHaveLength(3);
    // Offered first, beside the operations, with a worked blueprint of its own call in the request.
    expect(requests[0].tools[0].name).toBe('upsert_managed_component');
    expect(requests[0].system).toContain('upsert_managed_component');
    const context = JSON.stringify(requests[0].items[0]);
    expect(context).toContain('componentBlueprints');
    expect(context).toContain('Feature cards');
    // The first call was refused with the path of the one bad binding; the repair sent only that node.
    const refused = lastTool(requests[1]);
    expect(refused.error.details.fields).toEqual([
      { field: 'nodes[6].text', message: expect.stringMatching(/"people" items have no field "title"/) }
    ]);
    const made = lastTool(requests[2]);
    expect(made.ok).toBe(true);
    const def = env.session.state.components[made.definitionId];
    expect(def).toMatchObject({ kind: 'managed', owner: 'project', name: 'Team cards' });
    expect(Object.keys(def.properties)).toEqual(['heading', 'people']);
    expect(def.tree!.nodes.name).toMatchObject({ text: { $item: 'name' } });
    expect(Object.keys(def.parts)).toEqual(['root', 'card', 'photo']);
    expect(Object.keys(def.variantAxes!.tone.options)).toEqual(['light', 'dark']);
    const page = env.session.state.pages[home];
    expect(page.nodes[page.rootIds.at(-1)!]).toMatchObject({ kind: 'instance', definitionId: made.definitionId });
    expect(result!.changes.map((c) => c.label).join(' ')).toContain('Team cards');

    expect(env.session.historyInfo().entries.length).toBe(before + 1);
    expect((await env.session.undoGroup(runId)).ok).toBe(true);
    expect(env.session.state.components[made.definitionId]).toBeUndefined();
    expect(env.session.state.pages[home].rootIds).not.toContain(made.placed.nodeId);
  });

  // A table, asked for from Create component, at the window sizes that get the full and the focused tool (#3456).
  /** The latest <editor_context> a request carries, as the model reads it. */
  const editorContext = (req: CanonicalModelRequest): Record<string, any> => {
    const text = [...req.items]
      .reverse()
      .map((i) => (i as { text?: unknown }).text)
      .find((c): c is string => typeof c === 'string' && c.includes('<editor_context>'))!;
    return JSON.parse(/<editor_context>\s*([\s\S]*?)\s*<\/editor_context>/.exec(text)![1]);
  };
  for (const [label, capabilities, focused] of [
    ['a model with a large window', { contextWindowTokens: 200_000, maxOutputTokens: 4096 }, false],
    ['a native model with a small window', { contextWindowTokens: 32_000, contextWindowKnown: true, maxOutputTokens: 4096 }, true],
    [
      'a small constrained model',
      { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_768, contextWindowKnown: true, maxOutputTokens: 4096 },
      true
    ]
  ] as const) {
    it(`builds a comparison table on the theme's Table block from its blueprint, installed and bound, then edits one cell by ID, for ${label} (#3456)`, async () => {
      const TABLE = 'foundation.block.table';
      let blueprints: Array<{ upsert_managed_component: Record<string, any> }> = [];
      let offered = '';
      let made: { definitionId?: string; placed?: { nodeId: string }; repairHint?: string } = {};
      let edit: { rowId?: string; columnId?: string } = {};
      let edited: Record<string, unknown> = {};
      const env = await setup(
        [
          (req) => {
            blueprints = editorContext(req).componentBlueprints;
            const tool = req.tools.find((t) => t.name === 'upsert_managed_component')!;
            offered = JSON.stringify(tool);
            // The worked call shown first, sent as it is.
            return [call('m1', 'upsert_managed_component', { ...blueprints[0].upsert_managed_component, placeOnPage: { pageId: '/' } })];
          },
          (req) => {
            made = lastTool(req);
            return finish('Made Comparison table and put it on the home page.');
          },
          (req) => {
            expect(req.tools.map((t) => t.name)).toContain('edit_selected_table');
            // The IDs of the cell asked for, found by the names the model was shown.
            const shown = editorContext(req).selection.node.props.comparison as {
              columns: Array<{ id: string; label: string }>;
              rows: Array<{ id: string; cells: Record<string, Array<{ text: string }>> }>;
            };
            const feature = shown.columns.find((c) => c.label === 'Feature')!.id;
            edit = {
              rowId: shown.rows.find((r) => r.cells[feature]?.[0]?.text === 'Storage')!.id,
              columnId: shown.columns.find((c) => c.label === 'Plus')!.id
            };
            return [call('t1', 'edit_selected_table', { prop: 'comparison', action: 'setCell', ...edit, value: '1 TB' })];
          },
          (req) => {
            edited = lastTool(req);
            return finish('Changed the Plus storage to 1 TB.');
          }
        ],
        { codeEnabled: false, capabilities }
      );
      expect(env.session.state.components[TABLE]).toBeUndefined();
      const home = env.session.state.site.homePageId;
      const { result } = await env.run('Create a comparison table like the Features section and put it on the home page.', task);
      expect(result?.status).toBe('completed');
      // The table blueprint is shown first, ahead of the card grid "Features" also matches.
      expect(blueprints.map((b) => b.upsert_managed_component.name)).toEqual(['Comparison table', 'Feature cards']);
      // The tool this window is offered takes a theme block by componentId; only the full one names its parts.
      expect(offered).toContain('componentId');
      expect(offered).toContain('block.table');
      expect(offered.includes('a style row may name one of its parts')).toBe(!focused);
      // Built as it is: the block installed with it and bound to the design's table property, with nothing to repair.
      expect(made.repairHint).toBeUndefined();
      const def = env.session.state.components[made.definitionId!];
      expect(def.tree!.nodes.table).toMatchObject({ kind: 'instance', definitionId: TABLE, props: { table: { $prop: 'comparison' } } });
      expect(env.session.state.components[TABLE]).toBeDefined();
      const nodeId = made.placed!.nodeId;
      const [before] = tableOccurrences(env.session.state).filter((o) => o.nodeId === nodeId);
      expect(before.rendersAt.map((r) => [r.definitionId, r.prop])).toEqual([[TABLE, 'table']]);

      // A follow-up with the placement selected changes that one cell, by the row and column IDs it was shown.
      await env.run('Make Plus storage 1 TB', {
        pageId: home,
        selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId },
        selectionLabel: 'Comparison table'
      });
      expect(edited).not.toHaveProperty('error');
      const [after] = tableOccurrences(env.session.state).filter((o) => o.nodeId === nodeId);
      const expected = structuredClone(before.value);
      expected.rows.find((r) => r.id === edit.rowId)!.cells[edit.columnId!] = [{ text: '1 TB' }];
      expect(after.value).toEqual(expected);
      expect(after.value).not.toEqual(before.value);
      expect(env.session.state.components[def.id].properties.comparison).toEqual(def.properties.comparison);
    });
  }
});

describe('values the assistant commonly gets wrong', () => {
  const featureCards = (state: ReturnType<typeof createStarterState>) => {
    for (const p of Object.values(state.pages))
      for (const n of Object.values(p.nodes))
        if (n.kind === 'instance' && state.components[n.definitionId]?.componentId === 'features.grid')
          return { pageId: p.id, node: n as { id: string; props: Record<string, unknown> } };
    throw new Error('No feature grid in the starter');
  };

  it('refuses an unknown icon name and names some valid ones', () => {
    const state = createStarterState('business', 'Test', false);
    const { pageId, node } = featureCards(state);
    const item = (node.props.items as Array<{ id: string }>)[0];
    const op = (icon: string) => ({
      type: 'instance.setProp' as const,
      owner: { kind: 'page' as const, id: pageId },
      nodeId: node.id,
      prop: 'items',
      itemId: item.id,
      field: 'icon',
      value: icon
    });
    expect(() => applyOperations(state, [op('flux-capacitor')])).toThrow(
      /not an available icon.*Icons include .*sparkles.*read_project with sections \["icons"\] lists all \d+\.$/
    );
    expect(() => applyOperations(state, [op('leaf')])).not.toThrow();
  });

  it('keeps an icon saved under older rules when another field is edited', () => {
    const state = createStarterState('business', 'Test', false);
    const { pageId, node } = featureCards(state);
    const items = node.props.items as Array<Record<string, unknown> & { id: string }>;
    items[0].icon = 'flux-capacitor';
    const owner = { kind: 'page' as const, id: pageId };
    const { state: next } = applyOperations(state, [
      { type: 'instance.setProp', owner, nodeId: node.id, prop: 'items', itemId: items[0].id, field: 'title', value: 'Renamed' },
      { type: 'instance.listInsert', owner, nodeId: node.id, prop: 'items' }
    ]);
    expect(featureCards(next).node.props.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: 'Renamed', icon: 'flux-capacitor' })])
    );
    // A whole-list update that leaves it alone is fine too; changing it to another unknown name is not.
    const list = featureCards(next).node.props.items as Array<Record<string, unknown>>;
    expect(() => applyOperations(next, [{ type: 'instance.setProp', owner, nodeId: node.id, prop: 'items', value: list }])).not.toThrow();
    expect(() =>
      applyOperations(next, [
        {
          type: 'instance.setProp',
          owner,
          nodeId: node.id,
          prop: 'items',
          value: list.map((x, i) => (i === 0 ? { ...x, icon: 'warp-drive' } : x))
        }
      ])
    ).toThrow(/not an available icon/);
  });

  it('only uses available icons in the catalogue and starters', () => {
    const state = createStarterState('business', 'Test', true);
    const used: string[] = [];
    const walk = (v: unknown, schema: unknown) => {
      const s = schema as { type: string; fields?: Record<string, unknown> };
      if (s.type === 'icon' && typeof v === 'string') used.push(v);
      if (s.type === 'list' && Array.isArray(v))
        for (const item of v) for (const [f, fs] of Object.entries(s.fields ?? {})) walk((item as Record<string, unknown>)[f], fs);
    };
    for (const def of Object.values(state.components))
      for (const s of Object.values(def.properties)) walk((s as { default?: unknown }).default, s);
    for (const tree of [...Object.values(state.pages), state.site.shell.header, state.site.shell.footer])
      for (const n of Object.values(tree.nodes))
        if (n.kind === 'instance')
          for (const [k, v] of Object.entries(n.props))
            if (state.components[n.definitionId]?.properties[k]) walk(v, state.components[n.definitionId].properties[k]);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((i) => !(i in ICONS))).toEqual([]);
  });

  it('reads a bare text token ID as a token and refuses other text style strings', () => {
    expect(validateStyleValue('textStyle', { token: 'text.h2' })).toBeNull();
    expect(validateStyleValue('textStyle', 'text.h2')).toBeNull();
    expect(styleToCss('textStyle', 'text.h2')).toEqual(styleToCss('textStyle', { token: 'text.h2' }));
    expect(styleToCss('textStyle', 'text.h2').length).toBeGreaterThan(0);
    expect(validateStyleValue('textStyle', 'bold 24px serif')).toMatch(/token reference/);
  });

  it('describes catalogue components with compact property signatures', () => {
    const index = catalogueIndex('foundation');
    const grid = index.find((c) => c.componentId === 'features.grid')!;
    expect(grid.props.items).toMatch(/^list<.*icon:icon.*title:string/);
    expect(grid.parts.length).toBeGreaterThan(0);
    expect(index.some((c) => c.slots?.length)).toBe(true);
    expect(index.find((c) => c.componentId === 'cta.banner')!.props.heading).toBe('string');
  });
});

describe('components that are not reusable yet (#363)', () => {
  const lastTool = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);
  const lastSaid = (req: CanonicalModelRequest) => (req.items.at(-1) as { text?: string }).text ?? '';
  const SAMPLE = 'We design calm, practical homes for growing families.';
  type Def = { id: string; owner: { kind: 'component'; id: string }; root: string };
  const reusabilityOf = (session: ProjectSession, id: string) =>
    session.diagnostics().filter((d) => d.owner?.id === id && d.severity === 'warning');

  /** "Edit everywhere" on the home hero: a project copy every placement uses, which raises no warning of its own. */
  async function projectHero(session: ProjectSession): Promise<Def> {
    const home = session.state.pages[session.state.site.homePageId];
    const hero = home.nodes[home.rootIds[0]] as InstanceNode;
    const r = await session.apply(
      { operations: [{ type: 'component.fork', definitionId: hero.definitionId }] },
      { label: 'Edit everywhere', source: 'user' }
    );
    const id = (r.results![0] as { definitionId: string }).definitionId;
    expect(reusabilityOf(session, id)).toEqual([]);
    return { id, owner: { kind: 'component', id }, root: session.state.components[id].tree!.rootIds[0] };
  }
  const insertSample = (def: Def, expectedRevision: number) =>
    call('i1', 'apply_operations', {
      expectedRevision,
      operations: [{ type: 'node.insert', owner: def.owner, parentId: def.root, primitive: 'paragraph', text: SAMPLE }]
    });
  const nodeIdOf = (result: { results?: Array<{ nodeId?: string }> }) => result.results!.find((x) => x?.nodeId)!.nodeId!;
  const everywhere = (def: Def) => ({ selection: null, selectionLabel: null, component: { id: def.id, name: 'Split hero' } });

  it('tells a run about a component it made, sends it back once, and lists what it ignored on the result', async () => {
    const def: Def = { id: '', owner: { kind: 'component', id: '' }, root: '' };
    let inserted: {
      results?: Array<{ nodeId?: string }>;
      componentWarnings?: Array<{ code: string; definitionId: string; nodeId: string; message: string }>;
    } = {};
    let nudge = '';
    let finishedText = '';
    const env = await setup(
      [
        // A copy of the hero made by this request, then a fixed line added to it.
        () => {
          const home = env.session.state.pages[env.session.state.site.homePageId];
          return [
            call('d1', 'apply_operations', {
              expectedRevision: 0,
              operations: [
                {
                  type: 'component.duplicate',
                  definitionId: (home.nodes[home.rootIds[0]] as InstanceNode).definitionId,
                  name: 'Studio hero'
                }
              ]
            })
          ];
        },
        (req) => {
          def.id = (lastTool(req) as { results: Array<{ definitionId: string }> }).results[0].definitionId;
          def.owner = { kind: 'component', id: def.id };
          def.root = env.session.state.components[def.id].tree!.rootIds[0];
          expect(lastTool(req).componentWarnings).toBeUndefined();
          return [insertSample(def, 1)];
        },
        (req) => {
          inserted = lastTool(req);
          return finish('Added a hero with a line about the studio.');
        },
        (req) => {
          nudge = lastSaid(req);
          finishedText = env.events.filter((e) => e.kind === 'message').at(-1)?.message?.text ?? '';
          return finish('Left the line as it is.');
        }
      ],
      { managed: ['hero.split'] }
    );
    const { result } = await env.run('Make a hero for the studio with a line about what we do');
    const nodeId = nodeIdOf(inserted);
    // The change that made it says so, with the node to fix.
    expect(inserted.componentWarnings).toEqual([
      expect.objectContaining({ code: 'COMPONENT_UNBOUND_CONTENT', definitionId: def.id, nodeId })
    ]);
    expect(nudge).toContain('not reusable yet');
    expect(nudge).toContain(`(component ${def.id}, node ${nodeId})`);
    expect(nudge).toContain('node.setBinding');
    // The first answer is not shown as final while the model is sent back.
    expect(finishedText).toBe('');
    // Once: the model's second finish ends the run, kept and undoable, with the warning on the result.
    expect(env.adapter.requests).toHaveLength(4);
    expect(result?.status).toBe('completed');
    expect(result?.summary).toBe('Left the line as it is.');
    expect(result?.canUndo).toBe(true);
    expect(result?.incomplete).toBeUndefined();
    expect(result?.checks?.filter((c) => c.status === 'issue').map((c) => c.text)).toEqual([inserted.componentWarnings![0].message]);
  });

  it('finishes cleanly once the model binds what it left fixed', async () => {
    let def: Def = { id: '', owner: { kind: 'component', id: '' }, root: '' };
    let nodeId = '';
    const env = await setup(
      [
        () => [insertSample(def, 1)],
        (req) => {
          nodeId = nodeIdOf(lastTool(req));
          return finish('Added a line about the studio.');
        },
        () => [
          call('b1', 'apply_operations', {
            expectedRevision: 2,
            operations: [
              {
                type: 'component.setPropSchema',
                definitionId: def.id,
                prop: 'studio',
                schema: { type: 'string', label: 'Studio line', default: SAMPLE }
              },
              { type: 'node.setBinding', owner: def.owner, nodeId, field: 'text', binding: { $prop: 'studio' } }
            ]
          })
        ],
        () => finish('Made the line editable in each placement.')
      ],
      { codeEnabled: false, managed: ['hero.split'] }
    );
    def = await projectHero(env.session);
    const { result } = await env.run('Add a line about the studio to this hero', everywhere(def));
    expect(env.adapter.requests).toHaveLength(4);
    expect(result?.status).toBe('completed');
    expect(result?.summary).toBe('Made the line editable in each placement.');
    expect(result?.checks?.filter((c) => c.status === 'issue')).toEqual([]);
    const after = env.session.state.components[def.id];
    expect(after.tree!.nodes[nodeId]).toMatchObject({ text: { $prop: 'studio' } });
    expect(after.properties.studio).toMatchObject({ default: SAMPLE });
    expect(reusabilityOf(env.session, def.id)).toEqual([]);
  });

  it('leaves alone what the component already had, and what the request may not change', async () => {
    let def: Def = { id: '', owner: { kind: 'component', id: '' }, root: '' };
    let restyled: { componentWarnings?: unknown } = {};
    const env = await setup(
      [
        () => [
          call('s1', 'apply_operations', {
            expectedRevision: 2,
            operations: [
              {
                type: 'node.setStyle',
                owner: def.owner,
                nodeId: def.root,
                scope: 'base',
                property: 'background',
                value: { token: 'color.surface-alt' }
              }
            ]
          })
        ],
        (req) => {
          restyled = lastTool(req);
          return finish('Changed the background.');
        }
      ],
      { codeEnabled: false, managed: ['hero.split'] }
    );
    def = await projectHero(env.session);
    // The author's own fixed line, made before this request.
    const own = await env.session.apply(
      { operations: [{ type: 'node.insert', owner: def.owner, parentId: def.root, primitive: 'paragraph', text: SAMPLE }] },
      { label: 'Add text', source: 'user' }
    );
    expect(own.ok).toBe(true);
    expect(env.session.diagnostics().filter((d) => d.code === 'COMPONENT_UNBOUND_CONTENT')).toHaveLength(1);
    const { result } = await env.run('Use the alternate background on this hero', everywhere(def));
    expect(restyled.componentWarnings).toBeUndefined();
    expect(env.adapter.requests).toHaveLength(2);
    expect(result?.status).toBe('completed');
    expect(result?.checks?.filter((c) => c.status === 'issue')).toEqual([]);
  });

  it('never sends a narrower request back, and lists what it left', async () => {
    let def: Def = { id: '', owner: { kind: 'component', id: '' }, root: '' };
    let group = '';
    const env = await setup(
      [
        () => [
          call('t1', 'apply_operations', {
            expectedRevision: 2,
            operations: [{ type: 'node.insert', owner: def.owner, parentId: group, primitive: 'paragraph', text: SAMPLE }]
          })
        ],
        () => finish('Added a line inside the selected group.'),
        () => finish('Done.')
      ],
      { codeEnabled: false, managed: ['hero.split'] }
    );
    def = await projectHero(env.session);
    const r = await env.session.apply(
      { operations: [{ type: 'node.insert', owner: def.owner, parentId: def.root, primitive: 'stack' }] },
      { label: 'Add', source: 'user' }
    );
    group = (r.results![0] as { nodeId: string }).nodeId;
    // A selection may not add to the component's list fields or change what is outside it, so it is never sent back.
    const { result } = await env.run('Add a line here', {
      selection: { owner: def.owner, instancePath: [], nodeId: group },
      selectionLabel: 'Group'
    });
    expect(env.adapter.requests).toHaveLength(2);
    expect(result?.status).toBe('completed');
    expect(result?.checks?.filter((c) => c.status === 'issue').map((c) => c.text)).toEqual([
      expect.stringContaining('is written into the design')
    ]);
  });

  it('leaves a run near its step limit as it finished', async () => {
    let def: Def = { id: '', owner: { kind: 'component', id: '' }, root: '' };
    const env = await setup([() => [insertSample(def, 1)], () => finish('Added a line about the studio.'), () => finish('Done.')], {
      codeEnabled: false,
      managed: ['hero.split']
    });
    def = await projectHero(env.session);
    const turns = LIMITS.modelTurns;
    LIMITS.modelTurns = 3;
    try {
      const { result } = await env.run('Add a line about the studio to this hero', everywhere(def));
      expect(env.adapter.requests).toHaveLength(2);
      expect(result?.status).toBe('completed');
      expect(result?.summary).toBe('Added a line about the studio.');
      expect(result?.checks?.filter((c) => c.status === 'issue')).toHaveLength(1);
    } finally {
      LIMITS.modelTurns = turns;
    }
  });

  it('does not send a run back to change what its selection does not reach, and still says so', async () => {
    const env = await setup(
      [
        (_req) => {
          const home = env.session.state.pages[env.session.state.site.homePageId];
          return [
            call('u1', 'apply_operations', {
              expectedRevision: 0,
              operations: [
                { type: 'component.makeUnique', owner: { kind: 'page', id: home.id }, nodeId: home.rootIds[0], name: 'Spring hero' }
              ]
            })
          ];
        },
        () => finish('Made this hero its own design.'),
        () => finish('Done.')
      ],
      { managed: ['hero.split'] }
    );
    // The theme's hero, as this project holds it, has a fixed heading; theme components are never reported.
    // The session holds its project frozen: a hand edit is a changed copy put in its place.
    const changed = structuredClone(env.session.state);
    const home = changed.pages[changed.site.homePageId];
    const theme = changed.components[(home.nodes[home.rootIds[0]] as InstanceNode).definitionId];
    const root = theme.tree!.nodes[theme.tree!.rootIds[0]] as { children: string[] };
    theme.tree!.nodes.fixed = { id: 'fixed', kind: 'text', tag: 'h2', text: 'Spring offers' };
    root.children.push('fixed');
    env.session.state = changed;
    expect(env.session.diagnostics().filter((d) => d.code === 'COMPONENT_UNBOUND_CONTENT')).toEqual([]);
    const { result } = await env.run('Make this hero unique', {
      selection: { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: home.rootIds[0] },
      selectionLabel: 'Hero'
    });
    // Its copy is the run's, but a page selection cannot change a component's design: no second request.
    const copy = Object.values(env.session.state.components).find((d) => d.owner === 'project' && d.name === 'Spring hero')!;
    expect(reusabilityOf(env.session, copy.id).map((d) => d.nodeId)).toEqual(['fixed']);
    expect(env.adapter.requests).toHaveLength(2);
    expect(result?.status).toBe('completed');
    expect(result?.checks?.filter((c) => c.status === 'issue').map((c) => c.text)).toEqual([
      expect.stringContaining('the heading “Spring offers”')
    ]);
  });
});

describe('a copied component attached to a message (#3476)', () => {
  const homeOf = (st: ProjectState) => st.pages[st.site.homePageId];
  const sectionOf = (st: ProjectState, componentId: string) =>
    homeOf(st).rootIds.find((id) => st.components[(homeOf(st).nodes[id] as InstanceNode).definitionId]?.componentId === componentId)!;
  const defOf = (st: ProjectState, componentId: string) => (homeOf(st).nodes[sectionOf(st, componentId)] as InstanceNode).definitionId;
  /** The request's <editor_context>, from the user message that carries it. */
  const editorContext = (req: CanonicalModelRequest) => {
    const user = [...req.items].reverse().find((i) => i.kind === 'user' && i.text.includes('<editor_context>')) as { text: string };
    return JSON.parse(/<editor_context>\n([\s\S]*?)\n<\/editor_context>/.exec(user.text)![1]);
  };
  const lastResult = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);
  /** A project component named as the testimonials are, and a card that goes inside a section: names that could mislead. */
  const prepare = (s: ProjectState) => {
    const testimonials = s.components[defOf(s, 'testimonials.grid')];
    s.components.def_twin = {
      schemaVersion: 1,
      id: 'def_twin',
      componentId: 'def_twin',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: testimonials.name,
      description: '',
      category: 'content',
      tags: [],
      properties: {},
      parts: {},
      tree: { rootIds: ['n_root'], nodes: { n_root: { id: 'n_root', kind: 'element', tag: 'section', children: [] } } }
    } as never;
    s.components.def_card = {
      schemaVersion: 1,
      id: 'def_card',
      componentId: 'def_card',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Promo Card',
      insertAs: 'element',
      description: '',
      category: 'content',
      tags: [],
      properties: {},
      parts: {},
      tree: { rootIds: ['n_root'], nodes: { n_root: { id: 'n_root', kind: 'element', tag: 'div', children: [] } } }
    } as never;
  };

  it('tells the run the exact component, places a fresh copy of it under the hero, and undoes it in one step', async () => {
    let request: CanonicalModelRequest | null = null;
    let placed: { ok?: boolean; nodeId?: string } = {};
    const env = await setup(
      [
        (req) => {
          request = req;
          return [
            call('p1', 'place_attached_component', {
              expectedRevision: env.session.revision,
              pageId: env.session.state.site.homePageId,
              nodeId: sectionOf(env.session.state, 'hero.split')
            })
          ];
        },
        (req) => {
          placed = lastResult(req);
          return finish('Placed the testimonials under the hero.');
        }
      ],
      { prepare }
    );
    const before = structuredClone(env.session.state);
    const copied = defOf(before, 'testimonials.grid');
    const entries = env.session.historyInfo().entries.length;
    const { runId, result } = await env.run(`Put this ${before.components[copied].name} under the hero`, {
      scope: 'page',
      copiedComponent: { definitionId: copied, label: before.components[copied].name }
    });
    expect(result?.status).toBe('completed');
    // The run hears the attached component by its ID, is told how to read "this", and has the tool that places it.
    expect(editorContext(request!).attachedComponent).toEqual({
      definitionId: copied,
      name: before.components[copied].name,
      placesAs: 'section',
      theme: true
    });
    expect(request!.system).toContain('The user attached the component they copied');
    expect(request!.tools.map((t) => t.name)).toContain('place_attached_component');
    // A fresh placement of that definition, never the project component that shares its name, just after the hero.
    expect(placed.ok).toBe(true);
    const home = homeOf(env.session.state);
    const hero = home.rootIds.indexOf(sectionOf(before, 'hero.split'));
    expect(home.rootIds).toHaveLength(homeOf(before).rootIds.length + 1);
    expect(home.rootIds[hero + 1]).toBe(placed.nodeId);
    expect((home.nodes[placed.nodeId!] as InstanceNode).definitionId).toBe(copied);
    expect(Object.values(home.nodes).some((n) => n.kind === 'instance' && n.definitionId === 'def_twin')).toBe(false);
    // One History entry, which Undo takes back whole.
    expect(env.session.historyInfo().entries.length).toBe(entries + 1);
    expect((await env.session.undoGroup(runId)).ok).toBe(true);
    expect(homeOf(env.session.state).rootIds).toEqual(homeOf(before).rootIds);
    expect(homeOf(env.session.state).nodes[placed.nodeId!]).toBeUndefined();
  });

  it('places a copied element among the sections in a section of its own, as Insert does', async () => {
    let placed: { ok?: boolean; nodeId?: string } = {};
    const env = await setup(
      [
        () => [
          call('p1', 'place_attached_component', {
            expectedRevision: env.session.revision,
            pageId: env.session.state.site.homePageId,
            index: 1
          })
        ],
        (req) => {
          placed = lastResult(req);
          return finish('Placed the card.');
        }
      ],
      { prepare }
    );
    const before = structuredClone(env.session.state);
    await env.run('Add this as the second section', { scope: 'page', copiedComponent: { definitionId: 'def_card', label: 'Promo Card' } });
    expect(placed.ok).toBe(true);
    const home = homeOf(env.session.state);
    expect(home.rootIds).toHaveLength(homeOf(before).rootIds.length + 1);
    const section = home.nodes[home.rootIds[1]] as InstanceNode;
    expect(env.session.state.components[section.definitionId].componentId).toBe('layout.section');
    expect(section.slots?.content).toEqual([placed.nodeId]);
    expect((home.nodes[placed.nodeId!] as InstanceNode).definitionId).toBe('def_card');
  });

  it('answers the same call made again once, placing one copy', async () => {
    const results: Array<{ ok?: boolean; nodeId?: string }> = [];
    let args: Record<string, unknown> = {};
    const env = await setup(
      [
        () => (
          (args = { expectedRevision: env.session.revision, pageId: env.session.state.site.homePageId, index: 1 }),
          [call('p1', 'place_attached_component', args)]
        ),
        (req) => (results.push(lastResult(req)), [call('p1', 'place_attached_component', args)]),
        (req) => (results.push(lastResult(req)), finish('Placed the card.'))
      ],
      { prepare }
    );
    const before = homeOf(structuredClone(env.session.state)).rootIds.length;
    await env.run('Add this as the second section', { scope: 'page', copiedComponent: { definitionId: 'def_card', label: 'Promo Card' } });
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(results[1].nodeId).toBe(results[0].nodeId);
    expect(homeOf(env.session.state).rootIds).toHaveLength(before + 1);
  });

  it('says so, placing nothing, when the same call comes again after what it placed was removed', async () => {
    let args: Record<string, unknown> = {};
    let placed: { ok?: boolean; nodeId?: string } = {};
    let again: { ok?: boolean; error?: { code?: string } } = {};
    let removed: { ok?: boolean } = {};
    const env = await setup(
      [
        () => (
          (args = { expectedRevision: env.session.revision, pageId: env.session.state.site.homePageId, index: 1 }),
          [call('p1', 'place_attached_component', args)]
        ),
        (req) => {
          placed = lastResult(req);
          const owner = { kind: 'page', id: env.session.state.site.homePageId };
          const section = homeOf(env.session.state).rootIds[1];
          return [
            call('r1', 'apply_operations', {
              expectedRevision: env.session.revision,
              operations: [{ type: 'node.remove', owner, nodeId: section }]
            })
          ];
        },
        (req) => ((removed = lastResult(req)), [call('p1', 'place_attached_component', args)]),
        (req) => ((again = lastResult(req)), finish('Done.'))
      ],
      { prepare }
    );
    const before = homeOf(structuredClone(env.session.state)).rootIds;
    await env.run('Add this as the second section', { scope: 'page', copiedComponent: { definitionId: 'def_card', label: 'Promo Card' } });
    expect(placed.ok).toBe(true);
    expect(removed.ok, JSON.stringify(removed)).toBe(true);
    expect(again.ok, JSON.stringify(again)).toBe(false);
    expect(again.error?.code).toBe('CONFLICT');
    expect(homeOf(env.session.state).rootIds).toEqual(before);
  });

  it('says nothing of the clipboard to a message with nothing attached, and places nothing', async () => {
    let request: CanonicalModelRequest | null = null;
    let forced: { ok?: boolean; error?: { message?: string } } = {};
    const env = await setup(
      [
        (req) => {
          request = req;
          return [
            call('p1', 'place_attached_component', { expectedRevision: env.session.revision, pageId: env.session.state.site.homePageId })
          ];
        },
        (req) => {
          forced = lastResult(req);
          return finish('Nothing to place.');
        }
      ],
      { prepare }
    );
    const before = structuredClone(env.session.state);
    await env.run('Put this under the hero', { scope: 'page' });
    expect(editorContext(request!).attachedComponent).toBeUndefined();
    expect(request!.system).not.toContain('The user attached the component they copied');
    expect(request!.tools.map((t) => t.name)).not.toContain('place_attached_component');
    expect(forced.ok).not.toBe(true);
    expect(env.session.state.pages).toEqual(before.pages);
  });

  it('tells a question about it without offering to place it, and says when it has been deleted since', async () => {
    let asked: CanonicalModelRequest | null = null;
    const env = await setup([(req) => ((asked = req), finish('It is a card.'))], { prepare });
    await env.run('What is this?', { mode: 'ask', copiedComponent: { definitionId: 'def_card', label: 'Promo Card' } });
    expect(editorContext(asked!).attachedComponent).toMatchObject({ definitionId: 'def_card', name: 'Promo Card', placesAs: 'element' });
    expect(asked!.tools.map((t) => t.name)).not.toContain('place_attached_component');
    let gone: CanonicalModelRequest | null = null;
    const env2 = await setup([(req) => ((gone = req), finish('It was deleted.'))], { prepare });
    await env2.run('Put this under the hero', { scope: 'page', copiedComponent: { definitionId: 'def_deleted', label: 'Old banner' } });
    expect(editorContext(gone!).attachedComponent).toEqual({ definitionId: 'def_deleted', name: 'Old banner', removed: true });
  });

  it('refuses an attachment that cannot be read before it joins the conversation', async () => {
    const env = await setup([]);
    const ctx: ChatContext = {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    };
    expect((await env.orch.send('Put this under the hero', { ...ctx, copiedComponent: { definitionId: 5 } as never })).ok).toBe(false);
    expect((await env.orch.send('Put this under the hero', { ...ctx, copiedComponent: 'def_card' as never })).ok).toBe(false);
  });
});

describe('Make it my own (#3478)', () => {
  /** A theme section of the starter's theme, as the Components tab offers it. */
  const original = (s: ProjectState, componentId: string) => catalogueComponent(s.site.themeId, componentId)!;
  const rebuildContext = (def: { id: string; name: string }): Partial<ChatContext> => ({
    task: 'rebuild',
    rebuild: { definitionId: def.id, name: def.name }
  });
  /** The isolated preview as it measures a component that shows: in the requested widths, with nothing wrong. */
  const shows = (issues: (width: number, definitionId?: string) => unknown[] = () => []) => {
    const asked: Array<{ definitionId?: string; width: number }> = [];
    const inspect = async (steps: Parameters<NonNullable<SetupOptions['inspectComponent']>>[0]) => {
      for (const s of steps) asked.push({ definitionId: s.spec.definitionId, width: s.width });
      return steps.map((s) => ({
        state: 'ready' as const,
        definitionId: s.spec.definitionId,
        width: s.width,
        bounds: { x: 0, y: 0, width: s.width, height: 480 },
        text: 'Shown',
        report: { issues: issues(s.width, s.spec.definitionId), runtimeErrors: [] }
      }));
    };
    return { asked, inspect };
  };
  const made = (s: ProjectState, from: string) =>
    Object.values(s.components).filter((d) => d.owner === 'project' && d.provenance?.forkedFrom === from);

  for (const [componentId, design, change] of [
    ['hero.centered', HERO_REBUILD, 'Make it dark'],
    ['features.grid', GRID_REBUILD, 'Two columns instead of three']
  ] as const) {
    it(`rebuilds ${componentId} as a managed design that records it, checked at phone and desktop widths and kept as one step`, async () => {
      const preview = shows();
      let request: CanonicalModelRequest | undefined;
      const env = await setup(
        [
          (req) => {
            request = req;
            return [call('u1', 'upsert_managed_component', design)];
          },
          () => finish(`Built “${design.name}” from the original.`)
        ],
        { codeEnabled: false, inspectComponent: preview.inspect }
      );
      const { session } = env;
      const source = original(session.state, componentId);
      expect(rebuildRefusal(source)).toBeNull();
      const pages = JSON.stringify(session.state.pages);
      const installed = Object.hasOwn(session.state.components, source.id) ? JSON.stringify(session.state.components[source.id]) : null;
      const { result } = await env.run(change, rebuildContext(source));
      expect(result?.status, result?.summary).toBe('completed');
      // The model has the original before it builds, and only the tools the task needs.
      expect(request!.system).toContain('<original>');
      expect(request!.system).toContain(`"${componentId}"`);
      expect(request!.tools.map((t) => t.name).sort()).toEqual([...REBUILD_TOOLS].sort());
      // A managed design of the author's own, made by the run, that says where it came from.
      const [def] = made(session.state, source.id);
      expect(def).toMatchObject({
        kind: 'managed',
        owner: 'project',
        name: design.name,
        provenance: { createdBy: 'ai', forkedFrom: source.id }
      });
      expect(versionsOf(session.state.components, source.id).map((d) => d.id)).toContain(def.id);
      expect(Object.keys(def.properties)).toEqual(design.properties.map((p) => p.name));
      expect(validateState(session.state).filter((d) => d.severity === 'error')).toEqual([]);
      // Shown on its own at both widths before it was kept.
      expect(preview.asked).toEqual([
        { definitionId: def.id, width: 390 },
        { definitionId: def.id, width: 1280 }
      ]);
      expect(result?.checks).toContainEqual({ status: 'pass', text: `Shown on its own at phone and desktop widths: “${design.name}”.` });
      // Its card can compare the two, and offers nothing to continue.
      expect(result?.rebuilt).toEqual({ from: source.id, definitionId: def.id });
      expect(result?.incomplete).toBeUndefined();
      // Nothing else changed: no page, and not the original.
      expect(JSON.stringify(session.state.pages)).toBe(pages);
      expect(Object.hasOwn(session.state.components, source.id) ? JSON.stringify(session.state.components[source.id]) : null).toBe(
        installed
      );
      // One undo takes it away.
      expect(result?.canUndo).toBe(true);
      await session.undo();
      expect(made(session.state, source.id)).toEqual([]);
    });
  }

  describe('a section of a theme other than Foundation (#6330)', () => {
    afterEach(() => restorePacks());
    /** A project on Broadsheet as installed, its own split hero placed on Home. */
    const onBroadsheet = async (declared?: 'reviewed'): Promise<(s: ProjectState) => void> => {
      const root = mkdtempSync(join(tmpdir(), 'so-agent-broadsheet-'));
      dirs.push(root);
      const pack = await loadReleaseAs(writeReviewedRelease(root, { declared }).dir);
      registerPacks([...listThemes(), pack]);
      const blank = createStarterState('blank', 'Broadsheet', false);
      const { state } = applyOperations(applyOperations(blank, [{ type: 'theme.apply', themeId: 'broadsheet' }]).state, [
        {
          type: 'node.insert',
          owner: { kind: 'page', id: blank.site.homePageId },
          componentId: 'hero.split',
          props: { heading: 'The ferry’s last winter' }
        }
      ]);
      return (s) => void Object.assign(s, state);
    };

    it('is rebuilt from its own release’s code with the change asked for, its placement and the original as they were', async () => {
      const prepare = await onBroadsheet('reviewed');
      const preview = shows();
      let request: CanonicalModelRequest | undefined;
      const env = await setup(
        [
          (req) => {
            request = req;
            return [call('u1', 'upsert_managed_component', SPLIT_REBUILD)];
          },
          () => finish('Built “Split hero, picture first” from the original.')
        ],
        { codeEnabled: false, inspectComponent: preview.inspect, prepare }
      );
      const { session } = env;
      const source = session.state.components['broadsheet.hero.split'];
      const before = JSON.stringify([session.state.pages, source]);
      expect(before).toContain('"broadsheet.hero.split"');
      const { result } = await env.run('Put the picture first', rebuildContext(source));
      expect(result?.status, result?.summary).toBe('completed');
      // The model is given Broadsheet's markup, not Foundation's section of the same ID.
      expect(request!.system).toContain('hero__plate');
      expect(request!.system).toContain('What the river keeps');
      const [def] = made(session.state, source.id);
      expect(def).toMatchObject({
        kind: 'managed',
        owner: 'project',
        provenance: { createdBy: 'ai', forkedFrom: 'broadsheet.hero.split' }
      });
      expect(def.properties.heading.default).toBe(source.properties.heading.default);
      expect(def.tree!.nodes.inner).toMatchObject({ children: ['figure', 'copy'] });
      expect(validateState(session.state).filter((d) => d.severity === 'error')).toEqual([]);
      expect(preview.asked).toEqual([
        { definitionId: def.id, width: 390 },
        { definitionId: def.id, width: 1280 }
      ]);
      expect(JSON.stringify([session.state.pages, session.state.components[source.id]])).toBe(before);
    });

    it('is refused before any model is asked while its theme says nothing of it', async () => {
      const prepare = await onBroadsheet();
      const env = await setup([() => finish('Built it.')], { codeEnabled: false, inspectComponent: shows().inspect, prepare });
      const source = env.session.state.components['broadsheet.hero.split'];
      const sent = await env.orch.send('Put the picture first', {
        pageId: env.session.state.site.homePageId,
        pageTitle: 'Home',
        selection: null,
        selectionLabel: null,
        viewport: 1280,
        ...rebuildContext(source)
      });
      expect(JSON.stringify(sent)).toContain('hasn’t been checked');
      expect(env.adapter.requests).toEqual([]);
      expect(made(env.session.state, source.id)).toEqual([]);
    });
  });

  it('sends what the preview finds back to the model, and keeps the fix once both widths show it', async () => {
    // Too wide on a phone for as long as the stored design is the one first built: only a changed design passes.
    const FITTED = { ...HERO_REBUILD, name: 'Centered hero, dark, fitted' };
    const preview = shows((width, id) =>
      width === 390 && env.session.state.components[id!]?.name === HERO_REBUILD.name
        ? [{ kind: 'horizontal-overflow', message: 'The page is 620px wide.' }]
        : []
    );
    let told = '';
    const env = await setup(
      [
        () => [call('u1', 'upsert_managed_component', HERO_REBUILD)],
        () => finish('Built it.'),
        (req) => {
          told = JSON.stringify(req.items.at(-1));
          const id = made(env.session.state, original(env.session.state, 'hero.centered').id)[0].id;
          return [call('u2', 'upsert_managed_component', { ...FITTED, definitionId: id })];
        },
        () => finish('Fixed the phone width.')
      ],
      { codeEnabled: false, inspectComponent: preview.inspect }
    );
    const source = original(env.session.state, 'hero.centered');
    const { result } = await env.run('Make it dark', rebuildContext(source));
    expect(result?.status, result?.summary).toBe('completed');
    expect(told).toContain('wider than the screen at phone width (390px)');
    expect(made(env.session.state, source.id).map((d) => d.name)).toEqual([FITTED.name]);
    expect(preview.asked.map((a) => a.width)).toEqual([390, 1280, 390, 1280]);
    expect(env.adapter.requests).toHaveLength(4);
  });

  it('keeps nothing that still does not show once the repair passes are spent, or that the preview could not check', async () => {
    const wide = shows((width) => (width === 390 ? [{ kind: 'horizontal-overflow', message: 'The page is 620px wide.' }] : []));
    let session: ProjectSession | undefined;
    // Each repair pass rebuilds it, and it is still too wide on a phone.
    const fixAgain: Turn = () => [
      call(`u${Math.random()}`, 'upsert_managed_component', {
        ...HERO_REBUILD,
        definitionId: made(session!.state, original(session!.state, 'hero.centered').id)[0].id
      })
    ];
    const turns: Turn[] = [() => [call('u1', 'upsert_managed_component', HERO_REBUILD)], () => finish('Built it.')];
    for (let i = 0; i < LIMITS.repairPasses; i++) turns.push(fixAgain, () => finish('Fixed it.'));
    const failing = await setup(turns, { codeEnabled: false, inspectComponent: wide.inspect });
    session = failing.session;
    const source = original(failing.session.state, 'hero.centered');
    const pages = JSON.stringify(failing.session.state.pages);
    const { result } = await failing.run('Make it dark', rebuildContext(source));
    expect(result?.status).toBe('failed');
    expect(result?.summary).toContain('nothing was kept');
    // The first build and each repair pass, each ending its turn: no more, no fewer.
    expect(failing.adapter.requests).toHaveLength(2 + 2 * LIMITS.repairPasses);
    expect(wide.asked).toHaveLength(2 * (1 + LIMITS.repairPasses));
    expect(made(failing.session.state, source.id)).toEqual([]);
    expect(JSON.stringify(failing.session.state.pages)).toBe(pages);

    // No isolated preview to show it in: never kept unchecked, and never sent back to the model to fix.
    const unchecked = await setup([() => [call('u1', 'upsert_managed_component', HERO_REBUILD)], () => finish('Built it.')], {
      codeEnabled: false
    });
    const { result: none } = await unchecked.run('Make it dark', rebuildContext(source));
    expect(none?.status).toBe('failed');
    expect(none?.summary).toContain('could not be checked at phone and desktop widths');
    expect(none?.summary).toContain('can’t show a component on its own here');
    expect(unchecked.adapter.requests).toHaveLength(2);
    expect(made(unchecked.session.state, source.id)).toEqual([]);
  });

  it('refuses to place it, to build a second component, or to wrap the original, and builds only one', async () => {
    const preview = shows();
    const answers: Array<{ ok?: boolean; error?: unknown }> = [];
    const read = (req: CanonicalModelRequest) => answers.push(JSON.parse((req.items.at(-1) as { content: string }).content));
    let sourceId = '';
    const env = await setup(
      [
        (req) => {
          sourceId = (req.system.match(/definitionId "([^"]+)"/) ?? [])[1] ?? '';
          return [call('u1', 'upsert_managed_component', { ...HERO_REBUILD, placeOnPage: { pageId: env.session.state.site.homePageId } })];
        },
        (req) => {
          read(req);
          // The original inside a section of its own, by its componentId and by its definition.
          return [
            call('u2', 'upsert_managed_component', {
              ...HERO_REBUILD,
              nodes: [
                { kind: 'element', id: 'root', tag: 'section', children: ['original'] },
                { kind: 'instance', id: 'original', componentId: 'hero.centered' }
              ],
              parts: []
            })
          ];
        },
        (req) => {
          read(req);
          return [
            call('u3', 'upsert_managed_component', {
              ...HERO_REBUILD,
              nodes: [
                { kind: 'element', id: 'root', tag: 'section', children: ['original'] },
                { kind: 'instance', id: 'original', definitionId: sourceId }
              ],
              parts: []
            })
          ];
        },
        (req) => {
          read(req);
          return [call('u4', 'upsert_managed_component', HERO_REBUILD)];
        },
        (req) => {
          read(req);
          // A change to the design it built is held to the same rule: never the original inside it.
          const id = made(env.session.state, sourceId).find((d) => d.name === HERO_REBUILD.name)!.id;
          return [
            call('u4b', 'upsert_managed_component', {
              ...HERO_REBUILD,
              definitionId: id,
              nodes: [
                { kind: 'element', id: 'root', tag: 'section', children: ['original'] },
                { kind: 'instance', id: 'original', componentId: 'hero.centered' }
              ],
              parts: []
            })
          ];
        },
        (req) => {
          read(req);
          // Nor does it change any other component: not another design made from the same original, which the engine
          // alone would allow.
          const sibling = made(env.session.state, sourceId).find((d) => d.name === 'An earlier one')!.id;
          return [call('u4c', 'upsert_managed_component', { ...HERO_REBUILD, definitionId: sibling })];
        },
        (req) => {
          read(req);
          return [call('u5', 'upsert_managed_component', { ...HERO_REBUILD, name: 'A second one' })];
        },
        (req) => {
          read(req);
          return finish('Built it.');
        }
      ],
      // Installed, so the original can be named by its definition too, with a design made from it before.
      {
        codeEnabled: false,
        inspectComponent: preview.inspect,
        prepare: (s) => {
          const heroId = installComponent(s, 'hero.centered');
          const earlier = applyOperations(s, [
            {
              type: 'component.upsert',
              name: 'An earlier one',
              rebuiltFrom: heroId,
              properties: {},
              nodes: [{ kind: 'element', id: 'root', tag: 'section' }]
            } as EditOperation
          ]);
          const id = earlier.results[0].definitionId as string;
          s.components[id] = earlier.state.components[id];
        }
      }
    );
    const source = original(env.session.state, 'hero.centered');
    const { result } = await env.run('Make it dark', rebuildContext(source));
    expect(result?.status, result?.summary).toBe('completed');
    expect(answers.map((a) => a.ok === true)).toEqual([false, false, false, true, false, false, false]);
    expect(JSON.stringify(answers[0])).toContain('placeOnPage');
    expect(JSON.stringify(answers[1])).toContain(`places “${source.name}” itself`);
    expect(JSON.stringify(answers[2])).toContain(`places “${source.name}” itself`);
    expect(JSON.stringify(answers[4])).toContain(`places “${source.name}” itself`);
    expect(JSON.stringify(answers[5])).toContain('changes only the component it built');
    expect(JSON.stringify(answers[6])).toContain('already built');
    // The design as it was built, and the original as it was.
    const kept = made(env.session.state, source.id).find((d) => d.name !== 'An earlier one')!;
    expect(kept.name).toBe(HERO_REBUILD.name);
    expect(made(env.session.state, source.id).find((d) => d.name === 'An earlier one')!.tree!.rootIds).toHaveLength(1);
    expect(Object.keys(kept.tree!.nodes).length).toBeGreaterThan(3);
    expect(Object.values(kept.tree!.nodes).map((n) => n.kind)).not.toContain('instance');
    expect(
      made(env.session.state, source.id)
        .map((d) => d.name)
        .sort()
    ).toEqual(['An earlier one', HERO_REBUILD.name]);
    expect(
      Object.values(env.session.state.pages[env.session.state.site.homePageId].nodes).some(
        (n) => n.kind === 'instance' && made(env.session.state, source.id).some((d) => d.id === n.definitionId)
      )
    ).toBe(false);
  });

  it('refuses a component a design of its own cannot reproduce with its reason, before any model is asked', async () => {
    const env = await setup([], { codeEnabled: false, inspectComponent: shows().inspect });
    const { session, orch, adapter } = env;
    const ctx: ChatContext = {
      pageId: session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    };
    for (const [componentId, why] of [
      ['shell.header', 'shared header'],
      ['logos.strip', 'ticker'],
      ['site.search', 'searches the site']
    ]) {
      const def = original(session.state, componentId);
      const sent = await orch.send('Make it mine', { ...ctx, ...rebuildContext(def) });
      expect(sent.ok, componentId).toBe(false);
      expect(sent.message, componentId).toContain(why);
      expect(sent.message).toBe(rebuildRefusal(def));
    }
    // Neither a component the site's theme doesn't have, nor a request that also names something else.
    expect((await orch.send('Make it mine', { ...ctx, ...rebuildContext({ id: 'theme.nope', name: 'Nope' }) })).message).toContain(
      'no longer in the site'
    );
    const hero = original(session.state, 'hero.centered');
    expect((await orch.send('Make it mine', { ...ctx, ...rebuildContext(hero), scope: 'page' })).ok).toBe(false);
    expect((await orch.send('Make it mine', { ...ctx, ...rebuildContext(hero), mode: 'ask' })).ok).toBe(false);
    expect((await orch.send('Make it mine', { ...ctx, ...rebuildContext(hero), mode: 'source' as ChatContext['mode'] })).ok).toBe(false);
    expect(adapter.requests).toHaveLength(0);
    // Content mode protects the design.
    const locked = await setup([], {
      codeEnabled: false,
      inspectComponent: shows().inspect,
      prepare: (s) => void (s.manifest.editingMode = 'content')
    });
    expect(
      (await locked.orch.send('Make it mine', { ...ctx, pageId: locked.session.state.site.homePageId, ...rebuildContext(hero) })).message
    ).toContain('Content mode is on');
    expect(locked.adapter.requests).toHaveLength(0);
  });

  it('keeps a checked design at a limit without offering to continue, and turns a later “continue” away', async () => {
    const preview = shows();
    const looks = Array.from({ length: LIMITS.toolCalls + 5 }, (_, i): [string, string, unknown] => [
      `s${i}`,
      'search_components',
      { query: 'hero' }
    ]);
    const env = await setup([() => [call('u1', 'upsert_managed_component', HERO_REBUILD)], () => [calls(...looks)]], {
      codeEnabled: false,
      inspectComponent: preview.inspect
    });
    const source = original(env.session.state, 'hero.centered');
    const { result } = await env.run('Make it dark', rebuildContext(source));
    const [def] = made(env.session.state, source.id);
    expect(result).toMatchObject({
      status: 'partial',
      error: 'tool limit',
      canUndo: true,
      rebuilt: { from: source.id, definitionId: def.id }
    });
    expect(result?.incomplete).toBeUndefined();
    expect(result?.summary).toContain(`“${HERO_REBUILD.name}” is built`);
    expect(result?.summary).not.toMatch(/continue/i);
    expect(result?.checks).toContainEqual({
      status: 'pass',
      text: `Shown on its own at phone and desktop widths: “${HERO_REBUILD.name}”.`
    });
    // Carried on, it would run as an ordinary request with its words: it is refused, with what to do instead.
    const requests = env.adapter.requests.length;
    const again = await env.orch.send('continue', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    });
    expect(again.ok).toBe(false);
    expect(again.message).toContain('isn’t continued');
    // Nor as the request itself, as an old card's Continue would send it.
    const asked = await env.orch.send('continue', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      ...rebuildContext(source)
    });
    expect(asked.ok).toBe(false);
    expect(asked.message).toContain('isn’t continued');
    expect(env.adapter.requests).toHaveLength(requests);
    expect(made(env.session.state, source.id)).toHaveLength(1);
  });

  it('leaves no page unfinished, whatever page its words name', async () => {
    const env = await setup([() => [call('u1', 'upsert_managed_component', HERO_REBUILD)], () => finish('Built it.')], {
      codeEnabled: false,
      inspectComponent: shows().inspect,
      // A page with nothing on it yet, which an ordinary request that names it would be told to build.
      prepare: (s) => {
        const r = applyOperations(s, [{ type: 'page.create', title: 'Pricing' } as EditOperation]);
        s.pages = r.state.pages;
        s.site = r.state.site;
      }
    });
    const source = original(env.session.state, 'hero.centered');
    const { result } = await env.run('Build a tighter hero for the Pricing page', rebuildContext(source));
    expect(result?.status, result?.summary).toBe('completed');
    expect(result?.incomplete).toBeUndefined();
    expect(result?.unfinished).toBeUndefined();
    expect(env.adapter.requests).toHaveLength(2);
  });

  it('tells a run that finished without building anything to build it, once', async () => {
    const env = await setup(
      [
        () => finish('Here is what I would change.'),
        () => [call('u1', 'upsert_managed_component', HERO_REBUILD)],
        () => finish('Built it.')
      ],
      { codeEnabled: false, inspectComponent: shows().inspect }
    );
    const source = original(env.session.state, 'hero.centered');
    const { result } = await env.run('Make it dark', rebuildContext(source));
    expect(result?.status, result?.summary).toBe('completed');
    expect(JSON.stringify(env.adapter.requests[1].items.at(-1))).toContain('Nothing has been built yet');
    expect(made(env.session.state, source.id)).toHaveLength(1);
    // Told once: a run that still builds nothing ends there.
    const idle = await setup([() => finish('Here is what I would change.'), () => finish('Still nothing.'), () => finish('Unreachable.')], {
      codeEnabled: false,
      inspectComponent: shows().inspect
    });
    await idle.run('Make it dark', rebuildContext(source));
    expect(idle.adapter.requests).toHaveLength(2);
    expect(made(idle.session.state, source.id)).toEqual([]);
  });

  it('turns away “continue” sent as a Make it my own request, in a conversation with nothing before it', async () => {
    const env = await setup([], { codeEnabled: false, inspectComponent: shows().inspect });
    const source = original(env.session.state, 'hero.centered');
    const sent = await env.orch.send('continue', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      ...rebuildContext(source)
    });
    expect(sent.ok).toBe(false);
    expect(sent.message).toContain('isn’t continued');
    expect(env.adapter.requests).toHaveLength(0);
  });

  it('keeps nothing when Stop comes as the design is being kept', async () => {
    const env = await setup([() => [call('u1', 'upsert_managed_component', HERO_REBUILD)], () => finish('Built it.')], {
      codeEnabled: false,
      inspectComponent: shows().inspect
    });
    const { session, orch } = env;
    const keep = session.completeRun.bind(session);
    session.completeRun = (label, guest, stillWanted, notes) => {
      orch.stop();
      return keep(label, guest, stillWanted, notes);
    };
    const source = original(session.state, 'hero.centered');
    const { result } = await env.run('Make it dark', rebuildContext(source));
    expect(result?.status).toBe('cancelled');
    expect(result?.rebuilt).toBeUndefined();
    expect(made(session.state, source.id)).toEqual([]);
  });
});
