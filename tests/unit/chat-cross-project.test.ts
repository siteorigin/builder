/**
 * Two client sites and one assistant (#41). In Kloof a request attaches one of two photos both named "hero", the
 * model asks which to use, the author picks the other one and the edit lands; a new Kloof thread is left with an unsent
 * draft and an image. Then Lighthouse opens, as the app opens it (the assistant closes Kloof and is reset for the next
 * project): none of Kloof's drafts, asset IDs or conversations reaches Lighthouse's composer, its conversations or its
 * model, and Kloof's thread, question, answer and edit are all there when Kloof is opened again.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiEvent, ChatContext, Conversation } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import {
  chatStatePatch,
  cleanDrafts,
  cleanImages,
  draftFor,
  imagesFor,
  withDraft,
  withImages,
  type ChatDrafts,
  type ChatImages
} from '../../src/renderer/src/lib/chatDrafts';

type Turn = (req: CanonicalModelRequest) => ModelEvent[];

/** A scripted model that keeps a copy of every request it is sent, whichever project it came from. */
class RecordingAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  turns: Turn[] = [];
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    };
  }
  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : finish('Done.')) {
      if (signal.aborted) {
        yield { type: 'error', code: 'cancelled', message: 'Canceled' };
        return;
      }
      yield ev;
    }
  }
}

const call = (id: string, name: string, args: unknown): ModelEvent[] => [
  { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
];
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];
/** What the editor told the model with the request's latest message. */
const editorContext = (req: CanonicalModelRequest) => {
  const said = req.items
    .filter((i) => i.kind === 'user')
    .map((i) => (i as { text: string }).text)
    .filter((t) => t.includes('<editor_context>'))
    .at(-1)!;
  return JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(said)![1]) as { attachedImages?: unknown };
};
const toolResult = (req: CanonicalModelRequest, id: string) => {
  const item = req.items.find((i) => i.kind === 'tool_result' && i.callId === id) as { content: string } | undefined;
  return item ? (JSON.parse(item.content) as Record<string, unknown>) : undefined;
};

/** Two different photos with the same name, size and file name pattern: only the asset ID tells them apart. */
const photo = (id: string, file: string) => ({
  id,
  name: 'hero',
  file: `static/assets/${file}.jpg`,
  mime: 'image/jpeg',
  bytes: 1000,
  width: 1536,
  height: 1024,
  hash: id,
  kind: 'image' as const,
  createdAt: '2026-01-01T00:00:00Z'
});
const KLOOF_WARM = photo('a_kloofwarm', 'hero-1a2b3c4d');
const KLOOF_BLUE = photo('a_kloofblue', 'hero-5e6f7a8b');
const LIGHTHOUSE = photo('a_lighthse1', 'hero-9a0b1c2d');

/** Words that belong to Kloof alone: none of them may reach Lighthouse. */
const KLOOF_REQUEST = 'Use this photo for the Kloof hero, but ask me to compare it with the other hero photo';
const KLOOF_QUESTION = 'Which photo should the Kloof hero use?';
const KLOOF_ALT = 'Kloof living room in warm terracotta light';
const KLOOF_DRAFT = 'Kloof only: try the blue photo in the footer';
const KLOOF_ONLY = [KLOOF_WARM.id, KLOOF_BLUE.id, 'Kloof', KLOOF_REQUEST, KLOOF_QUESTION, KLOOF_ALT, KLOOF_DRAFT];

const heroOf = (s: ProjectState) => {
  const home = s.pages[s.site.homePageId];
  return {
    pageId: home.id,
    nodeId: home.rootIds[0],
    image: (home.nodes[home.rootIds[0]] as { props: Record<string, unknown> }).props.image as { assetId: string | null; alt: string }
  };
};

/**
 * What a project keeps of the composer between openings, as the editor saves it: the patches `chatStatePatch` writes
 * for an opening go into that project's workspace only, and an opening reads its own workspace back.
 */
interface Composer {
  key: string | null;
  drafts: ChatDrafts;
  images: ChatImages;
  conversationId: string | null;
}

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function client(name: string, assets: ReturnType<typeof photo>[]) {
  const dir = mkdtempSync(join(tmpdir(), 'so-client-'));
  dirs.push(dir);
  // The business starter without its sample photos: Home's hero has no image yet.
  const session = await ProjectSession.create(dir, createStarterState('business', name, false));
  sessions.push(session);
  expect(
    (
      await session.apply(
        { operations: assets.map((asset) => ({ type: 'asset.add' as const, asset })) },
        { label: 'Import', source: 'user' }
      )
    ).ok
  ).toBe(true);
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  };
  return {
    dir,
    session,
    ctx,
    chatDir: join(dir, '.siteorigin', 'sessions', 'chat'),
    workspace: {} as { chatDrafts?: unknown; chatImages?: unknown; chatConversation?: string }
  };
}

async function setup() {
  const kloof = await client('Kloof Light Studio', [KLOOF_WARM, KLOOF_BLUE]);
  const lighthouse = await client('Lighthouse Bakery', [LIGHTHOUSE]);
  const adapter = new RecordingAdapter();
  const events: AiEvent[] = [];
  let current: ProjectSession | null = kloof.session;
  const orch = new Orchestrator({
    session: () => current,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: () => undefined
  });
  let composer: Composer = { key: null, drafts: {}, images: {}, conversationId: null };
  const openings = new Map<string, typeof kloof>();
  let n = 0;
  /** The composer changes as the editor changes it; whatever it saves goes to the opening it names. */
  const edit = (next: Composer) => {
    const saved = chatStatePatch(composer, next);
    if (saved) Object.assign(openings.get(saved.key)!.workspace, saved.patch);
    composer = next;
  };
  /** Open a project as the app does: the assistant lets the last one go, and the composer reads this one's workspace. */
  const open = async (to: typeof kloof) => {
    await orch.close();
    current = to.session;
    orch.reset();
    const key = `${to.dir}#${++n}`;
    openings.set(key, to);
    const loaded = {
      key,
      drafts: cleanDrafts(to.workspace.chatDrafts),
      images: cleanImages(to.workspace.chatImages),
      conversationId: null
    };
    // Loading a project's own composer writes nothing, into it or into the project that was open.
    expect(chatStatePatch(composer, loaded)).toBeNull();
    edit(loaded);
    const { active } = await orch.loadConversations();
    edit({ ...composer, conversationId: active.id });
    return active;
  };
  /** The run has ended and its transcript is written (a save lands just after the assistant is idle, through a temporary file). */
  const settle = async () => {
    for (const end = Date.now() + 10_000; orch.busy && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
    expect(orch.busy).toBe(false);
    await orch.loadConversations();
  };
  /** A project's saved transcripts, once no write is under way. */
  const transcripts = async (dir: string) => {
    const now = () => (existsSync(dir) ? readdirSync(dir) : []);
    for (const end = Date.now() + 10_000; now().some((f) => !f.endsWith('.json')) && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 10));
    return now();
  };
  /** The question the run is waiting on. */
  const waiting = async () => {
    const q = () => [...events].reverse().find((e) => e.message?.questions?.length && e.message.questions.at(-1)!.answered === undefined);
    for (const end = Date.now() + 10_000; !q() && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
    const e = q()!;
    expect(e).toBeDefined();
    return { runId: e.runId!, question: e.message!.questions!.at(-1)! };
  };
  const stored = (dir: string, id: string) => JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')) as Conversation;
  return { kloof, lighthouse, adapter, events, orch, open, edit, composer: () => composer, settle, transcripts, waiting, stored };
}

describe('one client’s chat never reaches another’s (#41)', () => {
  it('keeps the drafts, attached photos, conversations and asset IDs of two clients apart, and brings the first back whole', async () => {
    const { kloof, lighthouse, adapter, orch, open, edit, composer, settle, transcripts, waiting, stored } = await setup();

    // Kloof: the blue photo is attached; the model asks which one to use, and the author picks the warm one.
    const kloofThread = await open(kloof);
    edit({
      ...composer(),
      drafts: withDraft(composer().drafts, kloofThread.id, KLOOF_REQUEST),
      images: withImages(composer().images, kloofThread.id, [KLOOF_BLUE.id])
    });
    adapter.turns.push(
      () =>
        call('q1', 'request_clarification', {
          question: KLOOF_QUESTION,
          assetIds: [KLOOF_WARM.id, KLOOF_BLUE.id],
          choices: ['Keep it as it is']
        }),
      (req) => {
        const assetId = /assetId: ([\w-]+)/.exec(String(toolResult(req, 'q1')?.answer))?.[1] ?? null;
        const hero = heroOf(kloof.session.state);
        return call('e1', 'apply_operations', {
          expectedRevision: kloof.session.revision,
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: hero.pageId },
              nodeId: hero.nodeId,
              prop: 'image',
              value: { assetId, alt: KLOOF_ALT }
            }
          ]
        });
      },
      () => finish('The Kloof hero uses the photo you chose.')
    );
    const sent = await orch.send(
      draftFor(composer().drafts, kloofThread.id),
      { ...kloof.ctx, assetIds: imagesFor(composer().images, kloofThread.id) },
      kloofThread.id
    );
    expect(sent.ok).toBe(true);
    // Sent, the message leaves the composer.
    edit({
      ...composer(),
      drafts: withDraft(composer().drafts, kloofThread.id, ''),
      images: withImages(composer().images, kloofThread.id, [])
    });
    const { runId, question } = await waiting();
    expect(question.images?.map((i) => i.assetId)).toEqual([KLOOF_WARM.id, KLOOF_BLUE.id]);
    expect(orch.answer(runId, question.id!, { assetId: KLOOF_WARM.id })).toBe(true);
    await settle();
    expect(heroOf(kloof.session.state).image).toEqual({ assetId: KLOOF_WARM.id, alt: KLOOF_ALT });
    const kloofRequests = adapter.requests.length;
    expect(editorContext(adapter.requests[0]).attachedImages).toEqual([{ assetId: KLOOF_BLUE.id, name: 'hero' }]);

    // A new Kloof thread, left with an unsent draft and the other photo attached.
    const draftThread = await orch.newConversation();
    edit({ ...composer(), conversationId: draftThread.id });
    edit({
      ...composer(),
      drafts: withDraft(composer().drafts, draftThread.id, KLOOF_DRAFT),
      images: withImages(composer().images, draftThread.id, [KLOOF_BLUE.id])
    });
    expect(kloof.workspace).toMatchObject({
      chatDrafts: { [draftThread.id]: KLOOF_DRAFT },
      chatImages: { [draftThread.id]: [KLOOF_BLUE.id] }
    });

    // Lighthouse opens. Its composer, its conversations and its workspace hold nothing of Kloof's.
    const lighthouseThread = await open(lighthouse);
    expect(lighthouseThread.messages).toEqual([]);
    expect([kloofThread.id, draftThread.id]).not.toContain(lighthouseThread.id);
    expect(composer().drafts).toEqual({});
    expect(composer().images).toEqual({});
    for (const id of [kloofThread.id, draftThread.id, lighthouseThread.id]) {
      expect(draftFor(composer().drafts, id)).toBe('');
      expect(imagesFor(composer().images, id)).toEqual([]);
    }
    expect((await orch.loadConversations()).list).toEqual([]);
    await expect(orch.openConversation(kloofThread.id)).rejects.toThrow();
    // Kloof's question is over, and a Lighthouse photo cannot answer it.
    expect(orch.answer(runId, question.id!, { assetId: LIGHTHOUSE.id })).toBe(false);
    // A Kloof photo that somehow came along is refused before any model hears of it.
    const stray = await orch.send('Use this photo', { ...lighthouse.ctx, assetIds: [KLOOF_BLUE.id] }, lighthouseThread.id);
    expect(stray.ok).toBe(false);
    expect(stray.message).toMatch(/no longer in Assets/);
    expect(adapter.requests.length).toBe(kloofRequests);

    // Lighthouse's own request, with its own photo named hero: the model hears of Lighthouse alone.
    edit({
      ...composer(),
      drafts: withDraft(composer().drafts, lighthouseThread.id, 'Make the Lighthouse hero warmer with this photo'),
      images: withImages(composer().images, lighthouseThread.id, [LIGHTHOUSE.id])
    });
    adapter.turns.push(
      () => call('s1', 'search_assets', { query: 'hero' }),
      () => finish('Lighthouse has one photo named hero.')
    );
    expect(
      (
        await orch.send(
          draftFor(composer().drafts, lighthouseThread.id),
          { ...lighthouse.ctx, assetIds: imagesFor(composer().images, lighthouseThread.id) },
          lighthouseThread.id
        )
      ).ok
    ).toBe(true);
    await settle();
    const lighthouseRequests = adapter.requests.slice(kloofRequests);
    expect(lighthouseRequests.length).toBe(2);
    const heard = JSON.stringify(lighthouseRequests);
    for (const word of KLOOF_ONLY) expect(heard).not.toContain(word);
    expect(editorContext(lighthouseRequests[0]).attachedImages).toEqual([{ assetId: LIGHTHOUSE.id, name: 'hero' }]);
    expect(JSON.stringify(toolResult(lighthouseRequests[1], 's1'))).toContain(LIGHTHOUSE.id);
    expect(heroOf(lighthouse.session.state).image.assetId).toBeNull();
    // Each project's transcripts are in its own folder, and Lighthouse's say nothing of Kloof.
    expect(await transcripts(lighthouse.chatDir)).toEqual([`${lighthouseThread.id}.json`]);
    expect(await transcripts(kloof.chatDir)).toEqual([`${kloofThread.id}.json`]);
    const lighthouseSaved = JSON.stringify(stored(lighthouse.chatDir, lighthouseThread.id));
    for (const word of KLOOF_ONLY) expect(lighthouseSaved).not.toContain(word);
    expect(JSON.stringify(lighthouse.workspace)).not.toMatch(/Kloof|a_kloof/);

    // Kloof again: its unsent draft and photo are back, and its first thread holds the question, the answer and the edit.
    await open(kloof);
    expect(draftFor(composer().drafts, draftThread.id)).toBe(KLOOF_DRAFT);
    expect(imagesFor(composer().images, draftThread.id)).toEqual([KLOOF_BLUE.id]);
    expect(JSON.stringify(kloof.workspace)).not.toMatch(/Lighthouse|a_lighthse/);
    expect((await orch.loadConversations()).list.map((c) => c.id)).toEqual([kloofThread.id]);
    const reopened = await orch.openConversation(kloofThread.id);
    const [request, reply] = reopened.messages;
    expect([request.role, request.text, request.images?.map((i) => i.assetId)]).toEqual(['user', KLOOF_REQUEST, [KLOOF_BLUE.id]]);
    expect(reply.role).toBe('assistant');
    expect(reply.questions?.[0]).toMatchObject({ text: KLOOF_QUESTION, answered: 'hero', answeredAssetId: KLOOF_WARM.id });
    expect(reply.questions?.[0].images?.map((i) => i.assetId)).toEqual([KLOOF_WARM.id, KLOOF_BLUE.id]);
    expect(reply.result?.status).toBe('completed');
    expect(JSON.stringify(reopened)).not.toMatch(/Lighthouse|a_lighthse/);
    expect(heroOf(kloof.session.state).image).toEqual({ assetId: KLOOF_WARM.id, alt: KLOOF_ALT });
  });

  it('a photo question left waiting when the client changes is stopped there, and answers nothing in the next client', async () => {
    const { kloof, lighthouse, adapter, orch, open, settle, waiting, stored } = await setup();
    const thread = await open(kloof);
    adapter.turns.push(() => call('q1', 'request_clarification', { question: KLOOF_QUESTION, assetIds: [KLOOF_WARM.id, KLOOF_BLUE.id] }));
    expect((await orch.send(KLOOF_REQUEST, { ...kloof.ctx, assetIds: [KLOOF_BLUE.id] }, thread.id)).ok).toBe(true);
    const { runId, question } = await waiting();
    const requests = adapter.requests.length;

    // Lighthouse opens while the question waits.
    const lighthouseThread = await open(lighthouse);
    await settle();
    expect(lighthouseThread.messages).toEqual([]);
    expect((await orch.loadConversations()).list).toEqual([]);
    // Neither project's photo answers it now, and no model hears of it again.
    expect(orch.answer(runId, question.id!, { assetId: LIGHTHOUSE.id })).toBe(false);
    expect(orch.answer(runId, question.id!, { assetId: KLOOF_WARM.id })).toBe(false);
    expect(orch.answer(runId, question.id!, 'Keep it as it is')).toBe(false);
    await new Promise((r) => setTimeout(r, 50));
    expect(adapter.requests.length).toBe(requests);
    expect(heroOf(lighthouse.session.state).image.assetId).toBeNull();
    expect(lighthouse.session.historyInfo().entries.filter((e) => e.source === 'ai')).toEqual([]);
    expect(existsSync(lighthouse.chatDir)).toBe(false);

    // Kloof keeps the stopped turn, its question unanswered, in its own folder.
    const kept = stored(kloof.chatDir, thread.id);
    expect(kept.messages[0].text).toBe(KLOOF_REQUEST);
    expect(kept.messages[1].questions?.[0]).toMatchObject({ text: KLOOF_QUESTION });
    expect(kept.messages[1].questions?.[0].answered).toBeUndefined();
    expect(kept.messages[1].result?.status).toBe('cancelled');
    expect(heroOf(kloof.session.state).image.assetId).toBeNull();
  });
});
