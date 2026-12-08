/**
 * The items an AI chat message names with `@` (#1999) reach the model by their IDs: <editor_context> mentioned lists
 * each with its name, address or page as the project has it when the request runs (or says it was removed), the run is
 * told how to read them, they never widen what an edit may change, and a request whose mentions cannot be read, or a
 * collaborator's request that carries any, is refused before it joins the conversation.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatContext, ChatMention } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ComponentDefinition, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { displayName } from '@engine/tree';
import { Orchestrator, type RunDelegation } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { codeMention, fileMention, MAX_CODE_CHARS, MAX_CODE_DRAFT_CHARS, mentionToken, messageMentions } from '@shared/chat-mentions';
import { CODE_MENTION_GUIDANCE, CODE_MENTION_SHORT, MENTION_GUIDANCE, mentionedNow } from '@agent/mentions';
import { singlePageChoice } from '@agent/scope';
import { ProjectSession } from '../../src/main/project/session';

function project(): ProjectState {
  const state = applyOperations(createStarterState('business', 'Riverside Solar', false), [
    {
      type: 'collection.create',
      collectionId: 'journal',
      name: 'Journal',
      kind: 'editorial',
      route: '/journal/',
      pages: { detail: true, archive: true }
    },
    { type: 'entry.create', collectionId: 'journal', entryId: 'en_panels', title: 'Choosing solar panels', draft: false, body: ['Notes.'] }
  ] as EditOperation[]).state;
  state.components.def_calc = {
    schemaVersion: 1,
    id: 'def_calc',
    componentId: 'def_calc',
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name: 'Solar Calculator',
    description: '',
    category: 'content',
    tags: [],
    properties: {},
    parts: {},
    tree: { rootIds: ['n_root'], nodes: { n_root: { id: 'n_root', kind: 'element', tag: 'div', children: [] } } }
  } as ComponentDefinition;
  state.assets.assets.a_guide = {
    id: 'a_guide',
    name: 'Solar guide',
    file: 'static/assets/guide.pdf',
    mime: 'application/pdf',
    bytes: 1,
    hash: 'g',
    kind: 'document',
    createdAt: '2026-01-01T00:00:00Z'
  } as AssetRecord;
  return state;
}

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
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
    yield { type: 'done', stopReason: 'end', text: 'Noted.', toolCalls: [] };
  }
}

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const editorContext = (req: CanonicalModelRequest) => {
  const user = req.items.findLast((i) => i.kind === 'user' && i.text.includes('<editor_context>')) as { text: string };
  return JSON.parse(user.text.split('<editor_context>\n')[1].split('\n</editor_context>')[0]) as Record<string, any>;
};

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'so-mentions-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, project());
  sessions.push(session);
  const adapter = new FakeAdapter();
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: () => undefined,
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b)
  });
  const home = session.state.site.homePageId;
  const base: ChatContext = {
    pageId: home,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    scope: 'page',
    mode: 'edit'
  };
  const send = async (text: string, ctx: ChatContext, delegation?: RunDelegation) => {
    const r = await orch.send(text, ctx, undefined, undefined, delegation);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
    return r;
  };
  return { session, adapter, orch, send, base, home };
}

describe('a message that names items with @', () => {
  it('tells the model each item by its IDs with its current name, and how to read them', async () => {
    const env = await setup();
    const s = env.session.state;
    const other = Object.values(s.pages).find((p) => p.id !== env.home && p.rootIds.length)!;
    const node = other.nodes[other.rootIds[0]];
    const mentions: ChatMention[] = [
      { kind: 'page', pageId: other.id, label: 'An old title' },
      { kind: 'section', pageId: other.id, nodeId: node.id, label: 'Top' },
      { kind: 'component', definitionId: 'def_calc', label: 'Solar Calculator' },
      { kind: 'collection', collectionId: 'journal', label: 'Journal' },
      { kind: 'entry', collectionId: 'journal', entryId: 'en_panels', label: 'Choosing solar panels' },
      { kind: 'asset', assetId: 'a_guide', label: 'Solar guide' }
    ];
    const text = `Put ${mentionToken(mentions[2])} under ${mentionToken(mentions[1])}`;
    expect(await env.send(text, { ...env.base, mentions })).toMatchObject({ ok: true });
    const req = env.adapter.requests[0];
    const ctx = editorContext(req);
    expect(ctx.mentioned).toEqual([
      { kind: 'page', pageId: other.id, title: other.title, route: other.route },
      {
        kind: 'section',
        pageId: other.id,
        nodeId: node.id,
        name: displayName(s, node),
        page: { title: other.title, route: other.route },
        ...(node.kind === 'instance' ? { component: s.components[node.definitionId].name, definitionId: node.definitionId } : {})
      },
      { kind: 'component', definitionId: 'def_calc', name: 'Solar Calculator', design: 'managed' },
      { kind: 'collection', collectionId: 'journal', name: 'Journal', entries: 1 },
      {
        kind: 'entry',
        collectionId: 'journal',
        entryId: 'en_panels',
        title: 'Choosing solar panels',
        collection: 'Journal',
        route: expect.stringContaining('/journal/')
      },
      { kind: 'asset', assetId: 'a_guide', name: 'Solar guide', type: 'document' }
    ]);
    // The words keep their tokens, so the model reads which item each one is where it is named.
    expect(req.items.at(-1)).toMatchObject({ kind: 'user', text: expect.stringContaining(text) });
    expect(req.system).toMatch(/named items in their message with @/);
    // Naming another page never widens an edit of this one.
    expect(ctx.allowedScope).toMatch(new RegExp(`^only .*\\(page ${env.home}\\)`));
    // Kept with the request, so Continue and Try again send the same items; the title reads as the author wrote it.
    const user = env.orch.conversation!.messages.find((m) => m.role === 'user')!;
    expect(user.context?.mentions).toEqual(mentions);
    expect(env.orch.conversation!.title).not.toMatch(/\]\(/);
    expect(env.orch.conversation!.title).toMatch(/@Solar Calculator/);
  });

  it('says an item is removed when it left the site before the request ran, and names it as the author did', async () => {
    const env = await setup();
    const mentions: ChatMention[] = [
      { kind: 'page', pageId: 'pg_gone', label: 'Old offers' },
      { kind: 'component', definitionId: 'def_gone', label: 'Old calculator' },
      { kind: 'collection', collectionId: 'gone', label: 'Old news' },
      { kind: 'section', pageId: env.home, nodeId: 'n_gone', label: 'Old banner' },
      { kind: 'entry', collectionId: 'journal', entryId: 'en_gone', label: 'Old post' },
      { kind: 'asset', assetId: 'a_gone', label: 'Old photo' }
    ];
    expect(await env.send('Bring these back', { ...env.base, mentions })).toMatchObject({ ok: true });
    expect(editorContext(env.adapter.requests[0]).mentioned).toEqual([
      { kind: 'page', pageId: 'pg_gone', name: 'Old offers', removed: true },
      { kind: 'component', definitionId: 'def_gone', name: 'Old calculator', removed: true },
      { kind: 'collection', collectionId: 'gone', name: 'Old news', removed: true },
      { kind: 'section', pageId: env.home, nodeId: 'n_gone', name: 'Old banner', removed: true },
      { kind: 'entry', collectionId: 'journal', entryId: 'en_gone', title: 'Old post', removed: true },
      { kind: 'asset', assetId: 'a_gone', name: 'Old photo', removed: true }
    ]);
  });

  it('adds nothing to a message that names nothing', async () => {
    const env = await setup();
    expect(await env.send('Tidy the hero', { ...env.base, mentions: [] })).toMatchObject({ ok: true });
    const req = env.adapter.requests[0];
    expect(editorContext(req)).not.toHaveProperty('mentioned');
    expect(req.system).not.toMatch(/named items in their message with @/);
    expect(env.orch.conversation!.messages.find((m) => m.role === 'user')!.context).not.toHaveProperty('mentions');
  });

  it('refuses mentions it cannot read, and a collaborator’s request that carries any', async () => {
    const env = await setup();
    const unreadable = { ok: false, message: 'Your message could not be read. Try sending it again.' };
    expect(await env.send('x', { ...env.base, mentions: [{ kind: 'widget', id: 'x', label: 'X' }] as never })).toMatchObject(unreadable);
    expect(await env.send('x', { ...env.base, mentions: 'pg_1' as never })).toMatchObject(unreadable);
    expect(
      await env.send('x', { ...env.base, mentions: [{ kind: 'section', pageId: env.home, label: 'No node' }] as never })
    ).toMatchObject(unreadable);
    const delegation: RunDelegation = { guestName: 'Sam', grantId: 'g_1', accept: () => null, check: () => null };
    expect(await env.send('x', { ...env.base, mentions: [{ kind: 'page', pageId: env.home, label: 'Home' }] }, delegation)).toMatchObject({
      ok: false,
      message: 'That request could not be read.'
    });
    expect(await env.send('x', { ...env.base, mentions: [] }, delegation)).toMatchObject({
      ok: false,
      message: 'That request could not be read.'
    });
    // More than a message carries is refused, never cut.
    const many = Array.from({ length: 21 }, (_, i) => ({ kind: 'page' as const, pageId: `pg_${i}`, label: `P${i}` }));
    expect(await env.send('x', { ...env.base, mentions: many })).toMatchObject(unreadable);
    expect(env.adapter.requests).toHaveLength(0);
    expect(env.orch.conversation?.messages ?? []).toHaveLength(0);
  });

  it('never reads an item’s name as the author asking for something', async () => {
    const env = await setup();
    const about = Object.values(env.session.state.pages).find((p) => p.id !== env.home)!;
    const named = mentionToken({ kind: 'page', pageId: about.id, label: 'Update the project brief description' });
    expect(
      await env.send(`Compare ${named} with the home page`, {
        ...env.base,
        scope: 'site',
        mentions: [{ kind: 'page', pageId: about.id, label: 'Update the project brief description' }]
      })
    ).toMatchObject({ ok: true });
    expect(env.adapter.requests[0].tools.map((t) => t.name)).not.toContain('update_project_brief');
  });
});

describe('a design token named with @ (#4544)', () => {
  const state = () => createStarterState('business', 'Riverside Solar', false);

  it('is told by its ID, name, kind and value, with the value a link comes to and the CSS variable it writes', () => {
    const s = state();
    s.tokens.overrides['color.brand'] = '#123456';
    s.tokens.custom.push({ id: 'color.mine', label: 'Mine', group: 'color', value: { token: 'color.brand' } });
    const told = mentionedNow(s, [
      { kind: 'token', tokenId: 'color.brand', label: 'Old brand' },
      { kind: 'token', tokenId: 'color.mine', label: 'Mine' },
      { kind: 'token', tokenId: 'text.h3', label: 'Heading 3' },
      { kind: 'token', tokenId: 'color.gone', label: 'Gone' }
    ]);
    expect(told[0]).toEqual({
      kind: 'token',
      tokenId: 'color.brand',
      name: 'Brand',
      group: 'color',
      value: '#123456',
      cssVariable: '--so-color-brand',
      overridden: true
    });
    expect(told[1]).toMatchObject({ tokenId: 'color.mine', value: { token: 'color.brand' }, resolvedValue: '#123456' });
    expect(told[2]).toMatchObject({
      tokenId: 'text.h3',
      group: 'text',
      cssVariables: ['family', 'size', 'line-height', 'weight', 'tracking', 'transform', 'features', 'variations'].map(
        (k) => `--so-text-h3-${k}`
      )
    });
    expect(told[2]).not.toHaveProperty('cssVariable');
    expect(told[3]).toEqual({ kind: 'token', tokenId: 'color.gone', name: 'Gone', removed: true });
    expect(MENTION_GUIDANCE).toMatch(/\{ token: tokenId \}/);
    expect(MENTION_GUIDANCE).toMatch(/\(prop "heading" = "Summer offers"\)/);
  });

  it('gives a colour its dark palette value too when the site has one', () => {
    const s = state();
    s.tokens.colorSchemeMode = 'system';
    s.tokens.darkOverrides = { 'color.brand': '#abcdef', 'color.accent': '#fedcba', 'color.muted': { token: 'color.accent' } };
    expect(mentionedNow(s, [{ kind: 'token', tokenId: 'color.brand', label: 'Brand' }])[0]).toMatchObject({
      darkValue: '#abcdef',
      darkOverridden: true
    });
    // A dark colour that follows another: the link, what it comes to in the dark palette, and that the site set it.
    const muted = mentionedNow(s, [{ kind: 'token', tokenId: 'color.muted', label: 'Muted text' }])[0];
    expect(muted).toMatchObject({ darkValue: { token: 'color.accent' }, darkResolvedValue: '#fedcba', darkOverridden: true });
    expect(muted.value).not.toEqual({ token: 'color.accent' });
    // One the site leaves to its light value.
    expect(mentionedNow(s, [{ kind: 'token', tokenId: 'color.text', label: 'Primary text' }])[0]).toMatchObject({ darkOverridden: false });
    expect(mentionedNow(s, [{ kind: 'token', tokenId: 'space.md', label: 'Medium' }])[0]).not.toHaveProperty('darkValue');
  });
});

describe('a message with code from the code editor (#4545)', () => {
  const PATH = 'src/lib/components/Hero.svelte';
  const CODE = '<script>\n  let { heading } = $props();\n</script>\n<a href="/about">About</a>';

  it('gives the model the file, the lines and their exact code, and how to read them', async () => {
    const env = await setup();
    const words = `${mentionToken(fileMention(PATH))} ${mentionToken(codeMention(PATH, 2, 4, CODE))}`;
    const text = `Why does ${words} warn?`;
    const mentions = messageMentions(text);
    expect(await env.send(text, { ...env.base, mentions })).toMatchObject({ ok: true });
    const req = env.adapter.requests[0];
    expect(editorContext(req).mentioned).toEqual([
      { kind: 'file', path: PATH, name: 'Hero.svelte' },
      { kind: 'code', path: PATH, startLine: 2, endLine: 4, name: 'Hero.svelte:2–4' }
    ]);
    // The exact code is in the message's words, as one JSON string straight after its chip.
    const said = (req.items.at(-1) as { text: string }).text;
    expect(said).toContain(text);
    expect(said).toContain(JSON.stringify(CODE));
    expect(req.system).toContain(CODE_MENTION_GUIDANCE.trim());
    // Kept with the request by its file and lines; the conversation's title reads the chips by name.
    const user = env.orch.conversation!.messages.find((m) => m.role === 'user')!;
    expect(user.context?.mentions).toEqual(mentions);
    expect(env.orch.conversation!.title).toMatch(/@Hero\.svelte:2–4/);
    expect(env.orch.conversation!.title).not.toContain('<script>');
  });

  it('keeps telling the model how to read code a follow-up is about, and tells a fine-tuned model in its short form', async () => {
    const env = await setup();
    const text = `What does ${mentionToken(codeMention(PATH, 2, 4, CODE))} do?`;
    expect(await env.send(text, { ...env.base, mentions: messageMentions(text) })).toMatchObject({ ok: true });
    // A follow-up names nothing, but the code it asks about is still in what the model hears.
    expect(await env.send('And why is it there?', env.base)).toMatchObject({ ok: true });
    expect(env.adapter.requests.at(-1)!.system).toContain(CODE_MENTION_GUIDANCE.trim());
    // A model fine-tuned for Builder gets the short system message, with the rule in a line.
    const caps = env.adapter.capabilities();
    env.adapter.capabilities = () => ({ ...caps, prompt: 'minimal' }) as typeof caps;
    expect(await env.send(text, { ...env.base, mentions: messageMentions(text) })).toMatchObject({ ok: true });
    expect(env.adapter.requests.at(-1)!.system).toContain(CODE_MENTION_SHORT);
    // A file named alone, with no code, is no code to read.
    const file = await setup();
    const named = `Tidy ${mentionToken(fileMention(PATH))}`;
    expect(await file.send(named, { ...file.base, mentions: messageMentions(named) })).toMatchObject({ ok: true });
    expect(file.adapter.requests[0].system).not.toContain(CODE_MENTION_GUIDANCE.trim());
  });

  it('never reads the words of code, or a file’s name, as the author asking for a tool', async () => {
    const words = 'Open the About page';
    const tools = async (text: string) => {
      const env = await setup();
      expect(await env.send(text, { ...env.base, mentions: messageMentions(text) })).toMatchObject({ ok: true });
      return env.adapter.requests[0].tools.map((t) => t.name);
    };
    expect(await tools(words)).toContain('open_page');
    expect(await tools(`Explain ${mentionToken(codeMention(PATH, 1, 1, `// ${words}`))}`)).not.toContain('open_page');
    expect(await tools(`Explain ${mentionToken(fileMention(`src/${words}.js`))}`)).not.toContain('open_page');
    // A code chip's name, with its lines, says nothing either.
    expect(await tools(`Explain ${mentionToken(codeMention(`src/${words}.js`, 1, 1, 'x'))}`)).not.toContain('open_page');
  });

  it('tells a run of other items nothing about code', async () => {
    const env = await setup();
    const mentions: ChatMention[] = [{ kind: 'component', definitionId: 'def_calc', label: 'Solar Calculator' }];
    expect(await env.send(`Tidy ${mentionToken(mentions[0])}`, { ...env.base, mentions })).toMatchObject({ ok: true });
    expect(env.adapter.requests[0].system).not.toContain(CODE_MENTION_GUIDANCE.trim());
  });

  it('never reads an address in the code as a page the request names', () => {
    const s = project();
    const other = Object.values(s.pages).find((p) => p.id !== s.site.homePageId && p.route !== '/')!;
    const code = mentionToken(codeMention(PATH, 1, 1, `<a href="${other.route}">x</a>`));
    const authority = { kind: 'page' as const, pageId: s.site.homePageId, label: 'Home' };
    expect(singlePageChoice(s, authority, `Fix ${code}`, [])).toBeNull();
    // The same address in the author's own words still names it.
    expect(singlePageChoice(s, authority, `Fix the link to ${other.route}`, [])).toMatchObject({ pageId: other.id });
  });

  it('refuses a message whose code takes it past what such a message holds, before it joins the conversation', async () => {
    const env = await setup();
    const code = mentionToken(codeMention(PATH, 1, 1, 'x'.repeat(MAX_CODE_CHARS)));
    const text = `${code} ${'y'.repeat(MAX_CODE_DRAFT_CHARS)}`;
    const r = await env.send(text, { ...env.base, mentions: messageMentions(text) });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('code from the code editor') });
    expect(env.adapter.requests).toEqual([]);
    expect(env.orch.conversation?.messages ?? []).toEqual([]);
    // As long a message with no code in it goes as it always has.
    expect(await env.send('y'.repeat(MAX_CODE_DRAFT_CHARS + 10), env.base)).toMatchObject({ ok: true });
  });
});
