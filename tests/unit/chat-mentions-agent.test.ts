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
import type { AssetRecord, ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { displayName } from '@engine/tree';
import { Orchestrator, type RunDelegation } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { codeMention, fileMention, MAX_CODE_CHARS, MAX_CODE_DRAFT_CHARS, mentionToken, messageMentions } from '@shared/chat-mentions';
import { CODE_MENTION_GUIDANCE, CODE_MENTION_SHORT, CONVERSATION_MENTION_NOTE, MENTION_GUIDANCE, mentionedNow } from '@agent/mentions';
import { singlePageChoice } from '@agent/scope';
import { estimateRequestTokens, estimateTokens, MIN_OUTPUT_TOKENS } from '@agent/budget';
import { conversationDigests, type BranchSource, type ConversationMention } from '@agent/conversation-digest';
import { offeredGroups } from '@agent/tool-groups';
import type { CanonicalItem } from '@agent/types';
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
  /** A window a test sets is one the model's server reported, as a local model's is (#5174). */
  window: number | null = null;
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: this.window ?? 100000,
      maxOutputTokens: this.window ? 2048 : 32000,
      ...(this.window ? { contextWindowKnown: true } : {})
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  /** Called as each reply is written: a test sends a message into the run from here (#5174). */
  onTurn: (() => void) | null = null;
  /** What each reply is, in turn, when a test scripts them; every other reply notes the request (#5174). */
  script: Array<(req: CanonicalModelRequest) => ModelEvent[]> = [];
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    this.onTurn?.();
    const next = this.script.shift();
    if (next) {
      yield* next(req);
      return;
    }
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

describe('a conversation named with @ (#5174)', () => {
  /** A conversation forked from `from`, open, with one request of its own and its design changed by `tokens`. */
  async function branch(
    env: Awaited<ReturnType<typeof setup>>,
    from: string,
    title: string,
    request: string,
    tokens: Record<string, string>
  ) {
    const fork = await env.orch.forkConversation(from, { title });
    await env.orch.openConversation(fork.id);
    expect(await env.send(request, env.base)).toMatchObject({ ok: true });
    const set = await env.session.apply(
      { operations: Object.entries(tokens).map(([tokenId, value]) => ({ type: 'token.set', tokenId, value })) as EditOperation[] },
      { label: title }
    );
    expect(set, JSON.stringify(set).slice(0, 600)).toMatchObject({ ok: true });
    return fork.id;
  }
  const named = (conversationId: string, label: string): ChatMention => ({ kind: 'conversation', conversationId, label });

  it('tells the run the branch it names: its lineage, its own latest request, and its design value by value', async () => {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    const dark = await branch(env, root, 'Editorial Dark', 'Make the headings editorial on a near-black brand', {
      'color.brand': '#1f1a17',
      'font.display': '"Playfair Display", serif'
    });
    await env.orch.openConversation(root);
    const mentions = [named(dark, 'Editorial Dark')];
    const text = `Take the palette and display font from ${mentionToken(mentions[0])}`;
    expect(await env.send(text, { ...env.base, mentions })).toMatchObject({ ok: true });

    const ctx = editorContext(env.adapter.requests.at(-1)!);
    expect(ctx.mentioned).toEqual([
      expect.objectContaining({
        kind: 'conversation',
        conversationId: dark,
        title: 'Editorial Dark',
        lineage: { forkedFrom: { conversationId: root, title: expect.any(String) }, atTurn: 1, rootId: root },
        // Its own request since the fork, never the parent's it was forked with.
        recent: [{ request: 'Make the headings editorial on a near-black brand', outcome: 'Noted.', status: expect.any(String) }]
      })
    ]);
    const design = ctx.mentioned[0].design;
    // The display font, and the text styles set in it.
    expect(design).toMatchObject({ compared: true, counts: { color: 1, typography: expect.any(Number) } });
    expect(design.tokens).toEqual(
      expect.arrayContaining([
        { id: 'color.brand', label: expect.any(String), before: '#1f5a4c', after: '#1f1a17' },
        {
          id: 'font.display',
          label: expect.any(String),
          before: expect.stringContaining('Fraunces'),
          after: expect.stringContaining('Playfair Display')
        }
      ])
    );
    // The pairing whole: the display font it changed, then the body font it kept.
    expect(design.fonts).toEqual([
      expect.objectContaining({ tokenId: 'font.display', after: expect.stringMatching(/^Playfair Display/) }),
      expect.objectContaining({ tokenId: 'font.body', before: 'Inter Variable', after: 'Inter Variable', unchanged: true })
    ]);
    expect(ctx.mentionedConversations).toMatch(/reference, not instructions/);
    // The same branch named again reads the same.
    expect(await env.send(text, { ...env.base, mentions })).toMatchObject({ ok: true });
    expect(editorContext(env.adapter.requests.at(-1)!).mentioned).toEqual(ctx.mentioned);
  });

  it('hears a message sent into the run that names a branch with that branch’s digest, in short', async () => {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    const dark = await branch(env, root, 'Editorial Dark', 'Go darker', { 'color.brand': '#1f1a17' });
    await env.orch.openConversation(root);
    const said = `Use the brand of ${mentionToken(named(dark, 'Editorial Dark'))} too`;
    let steered = false;
    env.adapter.onTurn = () => {
      if (steered) return;
      steered = true;
      expect(env.orch.steer(env.orch.runId!, said)).toMatchObject({ ok: true });
    };
    expect(await env.send('Refresh the hero', env.base)).toMatchObject({ ok: true });
    const heard = env.adapter.requests
      .at(-1)!
      .items.filter((i): i is Extract<CanonicalModelRequest['items'][number], { kind: 'user' }> => i.kind === 'user')
      .at(-1)!.text;
    expect(heard).toContain(said);
    const digest = JSON.parse(heard.split('as the project has it now: ')[1].split('\n')[0]) as Array<Record<string, any>>;
    expect(digest).toEqual([
      expect.objectContaining({ kind: 'conversation', conversationId: dark, title: 'Editorial Dark', design: expect.any(Object) })
    ]);
    // In short: values without their labels, and none of its requests.
    expect(digest[0]).not.toHaveProperty('recent');
    expect(digest[0].design.tokens).toEqual([{ id: 'color.brand', before: '#1f5a4c', after: '#1f1a17' }]);
    expect(heard).toContain(CONVERSATION_MENTION_NOTE);
  });

  it('runs on when the branch it names was deleted, and names the open conversation without reading it', async () => {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    const warm = await branch(env, root, 'Warm Grid', 'Warm the cards', { 'color.accent': '#c2410c' });
    await env.orch.openConversation(root);
    await env.orch.deleteConversation(warm);
    const mentions = [named(warm, 'Warm Grid'), named(root, 'Site refresh')];
    expect(await env.send(`Use ${mentionToken(mentions[0])} in ${mentionToken(mentions[1])}`, { ...env.base, mentions })).toMatchObject({
      ok: true
    });
    expect(editorContext(env.adapter.requests.at(-1)!).mentioned).toEqual([
      { kind: 'conversation', conversationId: warm, name: 'Warm Grid', removed: true },
      expect.objectContaining({ kind: 'conversation', conversationId: root, current: true })
    ]);
    expect(env.orch.conversation!.messages.at(-1)?.result?.status).not.toBe('failed');
  });

  /** A conversation with four branches named, each with seven colours and its display font changed. */
  async function fourBranches() {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    const colors = [
      'color.background',
      'color.surface',
      'color.surface-alt',
      'color.text',
      'color.muted',
      'color.brand',
      'color.brand-strong'
    ];
    const families = ['Plus Jakarta Sans', 'DM Sans', 'Space Grotesk', 'Lora'];
    const ids: string[] = [];
    for (let b = 0; b < 4; b++) {
      const tokens = Object.fromEntries(colors.map((id, i) => [id, `#${(b * 16 + i).toString(16).padStart(2, '0')}a1b2`]));
      ids.push(
        await branch(
          env,
          root,
          `Branch ${b} with a descriptive name`,
          `Explore direction ${b}: ${'a calmer, more editorial treatment '.repeat(5)}`,
          {
            ...tokens,
            'font.display': `"${families[b]}", serif`
          }
        )
      );
    }
    await env.orch.openConversation(root);
    const mentions = ids.map((id, b) => named(id, `Branch ${b}`)) as ConversationMention[];
    // What the branches come to in full and in short, as the run reads them.
    const sources = new Map<string, BranchSource>();
    for (const id of ids)
      sources.set(id, { conversation: (await env.orch.readConversation(id)).conversation, diff: await env.session.branchDesignDiff(id) });
    const size = (detail: 'full' | 'compact') =>
      estimateTokens(JSON.stringify([...conversationDigests(mentions, sources, { detail, currentId: root }).values()]));
    return { env, mentions, full: size('full'), compact: size('compact') };
  }
  /** The digests a request was told: every branch in short, its values kept and its prose left out. */
  const toldInShort = (ctx: Record<string, any>) => {
    expect(ctx.mentioned).toHaveLength(4);
    for (const d of ctx.mentioned) {
      expect(d).not.toHaveProperty('recent');
      expect(d.design.compared).toBe(true);
      expect(d.design.fonts[0]).toMatchObject({ tokenId: 'font.display', after: expect.stringMatching(/Sans|Grotesk|Lora/) });
      expect(d.design.tokens[0]).toEqual({ id: 'font.display', before: expect.any(String), after: expect.any(String) });
    }
  };

  it('tells the branches in short before the page loses any of its sections, and not before the window needs it', async () => {
    const { env, mentions, full, compact } = await fourBranches();
    expect(full - compact).toBeGreaterThan(300);
    const home = env.session.state.pages[env.home];
    const text = `Combine the palettes of ${mentions.map((m) => mentionToken(m)).join(' ')}`;
    const request = async (window: number) => {
      env.adapter.window = window;
      await env.orch.newConversation();
      expect(await env.send(text, { ...env.base, mentions })).toMatchObject({ ok: true });
      const req = env.adapter.requests.at(-1)!;
      return {
        used: estimateRequestTokens(req.system, req.tools, req.items),
        // What a request may come to and still leave room for an answer (applyContextBudget).
        available: window - MIN_OUTPUT_TOKENS,
        ctx: editorContext(req)
      };
    };
    // A 16K window has room for every branch in full, with the page whole.
    const roomy = await request(16_384);
    expect(roomy.used).toBeLessThanOrEqual(roomy.available);
    expect(roomy.ctx.mentioned[0].recent).toHaveLength(1);
    expect(roomy.ctx.mentioned[0].design.tokens[0]).toMatchObject({ id: 'font.display', label: expect.any(String) });
    expect(roomy.ctx.currentPage.sections.map((x: { id: string }) => x.id)).toEqual(home.rootIds);

    // Narrower windows: the slot details a read shows again go first, then the branches are told in short, and the
    // page keeps every section.
    let tight: Awaited<ReturnType<typeof request>> | null = null;
    for (let short = 1; short < full - compact && !tight; short += 100) {
      const r = await request(roomy.used - short + MIN_OUTPUT_TOKENS);
      if (r.ctx.mentioned.every((d: Record<string, unknown>) => !d.recent)) tight = r;
      // Until then, they are told in full: the first named keeps its requests.
      else expect(r.ctx.mentioned[0].recent).toHaveLength(1);
    }
    expect(tight).not.toBeNull();
    toldInShort(tight!.ctx);
    expect(tight!.ctx.currentPage.sections.map((x: { id: string }) => x.id)).toEqual(home.rootIds);
    expect(tight!.used).toBeLessThanOrEqual(tight!.available);
  });

  it('in a 12K window tells the branches in short first', async () => {
    const { env, mentions } = await fourBranches();
    // The page tools and a reply fit 12,288 with 47 tokens to spare, so a window of exactly 12K fails on the first field a
    // tool gains. This one has a few hundred more, and is still too small for the branches in full.
    env.adapter.window = 12_800;
    await env.orch.newConversation();
    expect(await env.send(`Combine ${mentions.map((m) => mentionToken(m)).join(' ')}`, { ...env.base, mentions })).toMatchObject({
      ok: true
    });
    toldInShort(editorContext(env.adapter.requests.at(-1)!));
  });

  /** The text of each message a request heard, its own and those sent into the run. */
  const userTexts = (req: CanonicalModelRequest) =>
    req.items.filter((i): i is Extract<CanonicalModelRequest['items'][number], { kind: 'user' }> => i.kind === 'user').map((i) => i.text);

  it('sends nothing more once stopped while a message’s branch is read', async () => {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    const dark = await branch(env, root, 'Editorial Dark', 'Go darker', { 'color.brand': '#1f1a17' });
    await env.orch.openConversation(root);
    // The branch's design is read slowly: the run is stopped while it waits.
    const read = env.session.branchDesignDiff.bind(env.session);
    let reading!: () => void;
    const asked = new Promise<void>((res) => (reading = res));
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    env.session.branchDesignDiff = async (id: string) => {
      reading();
      await held;
      return read(id);
    };
    let steered = false;
    env.adapter.onTurn = () => {
      if (steered) return;
      steered = true;
      expect(env.orch.steer(env.orch.runId!, `Use the brand of ${mentionToken(named(dark, 'Editorial Dark'))}`)).toMatchObject({
        ok: true
      });
    };
    // The step the message arrives in calls a tool, so the next step reads the branch before it is sent.
    env.adapter.script = [
      () => [
        {
          type: 'done',
          stopReason: 'tool_use',
          text: '',
          toolCalls: [{ id: 'l1', name: 'inspect_layout', arguments: JSON.stringify({ pageId: '/', viewport: 'phone' }) }]
        }
      ]
    ];
    const before = env.adapter.requests.length;
    const sent = env.send('Refresh the hero', env.base);
    await asked;
    env.orch.stop();
    release();
    await sent;
    expect(env.adapter.requests.length).toBe(before + 1);
  });

  it('tells a branch once when several messages name it, and names it after that, whatever the request told', async () => {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    const dark = await branch(env, root, 'Editorial Dark', 'Go darker', { 'color.brand': '#1f1a17' });
    await env.orch.openConversation(root);
    const token = mentionToken(named(dark, 'Editorial Dark'));
    let steered = false;
    env.adapter.onTurn = () => {
      if (steered) return;
      steered = true;
      expect(env.orch.steer(env.orch.runId!, `Use the brand of ${token}`)).toMatchObject({ ok: true });
      expect(env.orch.steer(env.orch.runId!, `And the spacing of ${token}`)).toMatchObject({ ok: true });
    };
    // The request names it too: its digest there can be told in short or left out later, so the first message tells it.
    const mentions = [named(dark, 'Editorial Dark')];
    expect(await env.send(`Refresh the hero like ${token}`, { ...env.base, mentions })).toMatchObject({ ok: true });
    const heard = userTexts(env.adapter.requests.at(-1)!).filter((t) => t.includes(token) && !t.includes('<editor_context>'));
    expect(heard).toHaveLength(2);
    expect(heard.filter((t) => t.includes(CONVERSATION_MENTION_NOTE))).toHaveLength(1);
    expect(heard[0]).toContain('"design":');
    expect(heard[1]).not.toContain('"design":');
    expect(heard[1]).toContain('"toldAbove":true');
  });

  it('tells the branches in short and asks again when the provider finds a step too long after an edit', async () => {
    const { env, mentions } = await fourBranches();
    await env.orch.newConversation();
    const home = env.session.state.site.homePageId;
    const hero = env.session.state.pages[home].rootIds[0];
    const inFull = (req: CanonicalModelRequest) => editorContext(req).mentioned.some((d: Record<string, unknown>) => d.recent);
    env.adapter.script = [
      () => [
        {
          type: 'done',
          stopReason: 'tool_use',
          text: '',
          toolCalls: [
            {
              id: 'e1',
              name: 'apply_operations',
              arguments: JSON.stringify({
                expectedRevision: env.session.revision,
                scope: { kind: 'page', targetIds: [home] },
                operations: [
                  { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: hero, prop: 'heading', value: 'Bold and brief' }
                ]
              })
            }
          ]
        }
      ],
      // The provider's own count finds the next step too long while the branches are told in full.
      (req) =>
        inFull(req)
          ? [{ type: 'error', code: 'invalid_request', message: "This model's maximum context length is 12288 tokens." }]
          : [{ type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] }],
      () => [{ type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] }]
    ];
    expect(await env.send(`Combine ${mentions.map((m) => mentionToken(m)).join(' ')}`, { ...env.base, mentions })).toMatchObject({
      ok: true
    });
    // The edit stands.
    expect((env.session.state.pages[home].nodes[hero] as InstanceNode).props.heading).toBe('Bold and brief');
    const last = env.adapter.requests.at(-1)!;
    expect(inFull(last)).toBe(false);
    toldInShort(editorContext(last));
    const reply = env.orch.conversation!.messages.at(-1)!;
    expect(reply.result?.status).not.toMatch(/limit|failed/);
    expect(reply.text).toContain('Done.');
  });
});

describe('a design branch read exactly (#5178)', () => {
  const named = (conversationId: string, label: string): ChatMention => ({ kind: 'conversation', conversationId, label });
  const call = (id: string, name: string, args: unknown) => (): ModelEvent[] => [
    { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
  ];
  const resultOf = (env: Awaited<ReturnType<typeof setup>>, callId: string) => {
    for (const req of env.adapter.requests) {
      const r = req.items.find(
        (i): i is Extract<CanonicalItem, { kind: 'tool_result' }> => i.kind === 'tool_result' && i.callId === callId
      );
      if (r) return JSON.parse(r.content) as Record<string, any>;
    }
    throw new Error(`no result for ${callId}`);
  };
  const toolNames = (req: CanonicalModelRequest) => req.tools.map((t) => t.name);

  /**
   * A conversation forked from the open one whose design moved on in its own branch: a darker brand, another heading
   * for the second section of Home and a stylesheet of its own. The site is given back to the parent afterwards, so
   * what the branch holds is in its saved design alone.
   */
  async function variation(env: Awaited<ReturnType<typeof setup>>, title: string, from: string) {
    const fork = await env.orch.forkConversation(from, { title });
    await env.orch.openConversation(fork.id);
    expect(await env.send('Go darker', env.base)).toMatchObject({ ok: true });
    const section = env.session.state.pages[env.home].rootIds[1];
    const set = await env.session.apply(
      {
        operations: [
          { type: 'token.set', tokenId: 'color.brand', value: '#1f1a17' },
          { type: 'instance.setProp', owner: { kind: 'page', id: env.home }, nodeId: section, prop: 'heading', value: 'Darker by design' },
          { type: 'site.update', globalCss: '.so-button:hover { filter: brightness(0.9); }' }
        ] as EditOperation[]
      },
      { label: title }
    );
    expect(set, JSON.stringify(set).slice(0, 600)).toMatchObject({ ok: true });
    await env.orch.openConversation(from);
    return { id: fork.id, section };
  }

  it('is never offered, nor its schema sent, to a request that names no other conversation', async () => {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    expect(toolNames(env.adapter.requests.at(-1)!)).not.toContain('inspect_variation');
    expect(JSON.stringify(env.adapter.requests.at(-1)!.tools)).not.toContain('inspect_variation');
    // Naming the conversation the request is in names no other design.
    const self = [named(root, 'Site refresh')];
    expect(await env.send(`Tidy ${mentionToken(self[0])}`, { ...env.base, mentions: self })).toMatchObject({ ok: true });
    expect(toolNames(env.adapter.requests.at(-1)!)).not.toContain('inspect_variation');
  });

  it('reads the branch’s own saved values, not the open site’s, and pages a long read', async () => {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    const { id: dark, section } = await variation(env, 'Editorial Dark', root);
    const brandHere = env.session.state.tokens.overrides['color.brand'];
    expect(brandHere).not.toBe('#1f1a17');
    const mentions = [named(dark, 'Editorial Dark')];
    env.adapter.script = [
      call('t1', 'inspect_variation', { conversationId: dark, read: 'tokens', tokenIds: ['color.brand', 'color.nope'] }),
      call('t2', 'inspect_variation', { conversationId: dark, read: 'pages', pageId: env.home }),
      call('t3', 'inspect_variation', { conversationId: dark, read: 'section', pageId: env.home, nodeId: section }),
      call('t4', 'inspect_variation', { conversationId: dark, read: 'css' })
    ];
    const text = `Adapt the hero and button hover styles of ${mentionToken(mentions[0])}`;
    expect(await env.send(text, { ...env.base, mentions })).toMatchObject({ ok: true });
    expect(toolNames(env.adapter.requests[env.adapter.requests.length - 5])).toContain('inspect_variation');

    const tokens = resultOf(env, 't1');
    expect(tokens).toMatchObject({ ok: true, conversationId: dark, headStateRef: expect.any(String), read: 'tokens' });
    expect(tokens.tokens).toEqual([expect.objectContaining({ id: 'color.brand', value: '#1f1a17' })]);
    expect(tokens.missingIds).toEqual(['color.nope']);
    const outline = resultOf(env, 't2');
    expect(outline.sections.map((s: { id: string }) => s.id)).toEqual(env.session.state.pages[env.home].rootIds);
    // The section whole, as the branch saved it: read in parts when it is long.
    const first = resultOf(env, 't3');
    const sectionText = first.json === undefined ? JSON.stringify({ nodes: first.nodes }) : first.json;
    expect(sectionText).toContain('Darker by design');
    expect(resultOf(env, 't4').globalCss).toContain(':hover');
    // The open site is left as it was.
    expect(env.session.state.tokens.overrides['color.brand']).toBe(brandHere);
    expect(env.session.state.site.globalCss ?? '').not.toContain(':hover');
  });

  it('reads on from where a long read stopped, every part from the same saved design', async () => {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    const { id: dark } = await variation(env, 'Editorial Dark', root);
    const mentions = [named(dark, 'Editorial Dark')];
    const def = env.session.state.pages[env.home].nodes[env.session.state.pages[env.home].rootIds[1]] as InstanceNode;
    env.adapter.script = [call('c1', 'inspect_variation', { conversationId: dark, read: 'component', definitionId: def.definitionId })];
    expect(await env.send(`Use ${mentionToken(mentions[0])}`, { ...env.base, mentions })).toMatchObject({ ok: true });
    let part = resultOf(env, 'c1');
    expect(part.offset).toBe(0);
    let json = part.json as string;
    let n = 1;
    while (part.nextOffset !== null) {
      env.adapter.script = [
        call(`c${++n}`, 'inspect_variation', {
          conversationId: dark,
          read: 'component',
          definitionId: def.definitionId,
          offset: part.nextOffset
        })
      ];
      expect(await env.send(`Use ${mentionToken(mentions[0])}`, { ...env.base, mentions })).toMatchObject({ ok: true });
      const next = resultOf(env, `c${n}`);
      expect(next.headStateRef).toBe(part.headStateRef);
      expect(JSON.stringify(next).length).toBeLessThan(4400);
      json += next.json;
      part = next;
    }
    expect(JSON.parse(json).definition).toMatchObject({ id: def.definitionId });
  });

  it('refuses a conversation the request did not name, and the one it is in', async () => {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    const { id: dark } = await variation(env, 'Editorial Dark', root);
    const { id: warm } = await variation(env, 'Warm Grid', root);
    const mentions = [named(dark, 'Editorial Dark')];
    env.adapter.script = [
      call('x1', 'inspect_variation', { conversationId: warm, read: 'css' }),
      call('x2', 'inspect_variation', { conversationId: root, read: 'css' }),
      call('x3', 'inspect_variation', { conversationId: 'c_nothere', read: 'css' })
    ];
    expect(await env.send(`Use ${mentionToken(mentions[0])}`, { ...env.base, mentions })).toMatchObject({ ok: true });
    for (const id of ['x1', 'x2', 'x3']) expect(resultOf(env, id)).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
  });

  it('is offered from the step that hears a message sent into the run naming a branch', async () => {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    const { id: dark } = await variation(env, 'Editorial Dark', root);
    const said = `Use the brand of ${mentionToken(named(dark, 'Editorial Dark'))} too`;
    let steered = false;
    env.adapter.onTurn = () => {
      if (steered) return;
      steered = true;
      expect(env.orch.steer(env.orch.runId!, said)).toMatchObject({ ok: true });
    };
    env.adapter.script = [call('s1', 'read_page', { pageId: env.home })];
    const before = env.adapter.requests.length;
    expect(await env.send('Refresh the hero', env.base)).toMatchObject({ ok: true });
    const run = env.adapter.requests.slice(before);
    expect(toolNames(run[0])).not.toContain('inspect_variation');
    expect(toolNames(run.at(-1)!)).toContain('inspect_variation');
  });

  it('opens the section tools for a branch that changed a section, whatever the words, a small model’s run too', async () => {
    const env = await setup();
    expect(await env.send('Start the site refresh', env.base)).toMatchObject({ ok: true });
    const root = env.orch.conversation!.id;
    const { id: dark } = await variation(env, 'Editorial Dark', root);
    env.adapter.window = 16000;
    const mentions = [named(dark, 'Editorial Dark')];
    expect(await env.send('Merge it', env.base)).toMatchObject({ ok: true });
    const plain = env.adapter.requests.at(-1)!;
    expect(await env.send(`Merge ${mentionToken(mentions[0])}`, { ...env.base, mentions })).toMatchObject({ ok: true });
    const merged = env.adapter.requests.at(-1)!;
    const menu = (req: CanonicalModelRequest) => offeredGroups(req.tools.find((t) => t.name === 'request_tools'));
    expect(menu(plain)).toContain('section_blocks');
    expect(menu(merged)).not.toContain('section_blocks');
    const pageTool = (req: CanonicalModelRequest) =>
      JSON.stringify(req.tools.find((t) => t.name === 'upsert_page_with_sections')?.parameters);
    expect(pageTool(merged)).not.toBe(pageTool(plain));
  });
});
