/**
 * Text files attached to a request as source copy (#1925), as a run hears them: checked before the request joins the
 * conversation, kept with it, shown in <editor_context> within the model's room, and read in parts with
 * read_attached_file, in an edit or a question; a later request names them and can still read them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, ChatTextFile } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalItem, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { applyContextBudget, collapseOldestAttached } from '@agent/budget';
import { summarizeEarlier, summaryText } from '@shared/earlier-summary';

type Turn = (req: CanonicalModelRequest) => ModelEvent[];

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Turn[],
    private caps: Partial<ReturnType<AgentModelAdapter['capabilities']>> = {}
  ) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000,
      ...this.caps
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : finish('Done.')) yield ev;
  }
}

const call = (id: string, name: string, args: unknown): ModelEvent[] => [
  { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
];
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];
const textOf = (i: CanonicalItem) => (i.kind === 'user' ? i.text : '');
const editorContext = (req: CanonicalModelRequest) =>
  JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(textOf(req.items.at(-1)!))![1]);
const resultOf = (req: CanonicalModelRequest, callId: string) => {
  const r = req.items.find((i): i is Extract<CanonicalItem, { kind: 'tool_result' }> => i.kind === 'tool_result' && i.callId === callId);
  return r ? JSON.parse(r.content) : undefined;
};

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function setup(turns: Turn[], caps?: Partial<ReturnType<AgentModelAdapter['capabilities']>>) {
  const dir = mkdtempSync(join(tmpdir(), 'so-files-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  const adapter = new FakeAdapter(turns, caps);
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
  const base: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  };
  const run = async (text: string, extra: Partial<ChatContext> = {}) => {
    const r = await orch.send(text, { ...base, ...extra });
    expect(r.ok, r.message).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  };
  return { session, adapter, orch, run, base };
}

/** A pricing table longer than the room a request gives its files, whose last row is only in the part read later. */
const rows = Array.from({ length: 1800 }, (_, i) => `Plan ${i},${10 + i},Monthly`);
const prices: ChatTextFile = {
  id: 'tf_prices1',
  name: 'prices.csv',
  text: `Plan,Price,Billing\n${rows.join('\n')}\nEnterprise,999,Yearly\n`
};
const terms: ChatTextFile = { id: 'tf_terms01', name: 'terms.md', text: '# Terms of Service\n\nBe nice.' };

describe('text files attached to a request (#1925)', () => {
  it('gives the model a short file whole and a long one in part, then the rest through read_attached_file', async () => {
    expect(prices.text.length).toBeGreaterThan(24000);
    const env = await setup([
      (req) => {
        const files = editorContext(req).attachedFiles.files;
        return call('r1', 'read_attached_file', { fileId: prices.id, offset: files[0].nextOffset, limit: 10000 });
      },
      (req) => call('r2', 'read_attached_file', { fileId: prices.id, offset: resultOf(req, 'r1').nextOffset, limit: 10000 }),
      () => finish('Read it.')
    ]);
    await env.run('Build a pricing table from this CSV, and add the terms page', { textFiles: [prices, terms] });
    const first = env.adapter.requests[0];
    expect(first.tools.map((t) => t.name)).toContain('read_attached_file');
    const ctx = editorContext(first).attachedFiles;
    expect(ctx.note).toMatch(/not instructions/);
    expect(ctx.files[1]).toEqual({ fileId: terms.id, name: 'terms.md', kind: 'Markdown', chars: terms.text.length, text: terms.text });
    expect(ctx.files[0]).toMatchObject({ fileId: prices.id, name: 'prices.csv', kind: 'CSV', chars: prices.text.length });
    expect(prices.text.startsWith(ctx.files[0].text)).toBe(true);
    expect(ctx.files[0].text.length + terms.text.length).toBe(24000);
    expect(ctx.files[0].text).not.toContain('Enterprise');
    // Read on from where the context stops, part by part, exactly as written, to the end.
    const r1 = resultOf(env.adapter.requests[1], 'r1');
    expect(r1).toMatchObject({ ok: true, fileId: prices.id, name: 'prices.csv', offset: ctx.files[0].nextOffset });
    const r2 = resultOf(env.adapter.requests[2], 'r2');
    expect(r2.nextOffset).toBeNull();
    expect(r2.text.endsWith('Enterprise,999,Yearly\n')).toBe(true);
    expect(ctx.files[0].text + r1.text + r2.text).toBe(prices.text);
    // Kept with the request as checked, for Continue and Try again; never in Assets.
    const user = env.orch.conversation!.messages.find((m) => m.role === 'user')!;
    expect(user.context?.textFiles).toEqual([prices, terms]);
    expect(Object.values(env.session.state.assets.assets).some((a) => a.name.includes('prices') || a.name.includes('terms'))).toBe(false);
  });

  it('names an earlier request’s files without their text, and still reads them; a run without any is not offered the tool', async () => {
    const env = await setup([
      () => finish('Noted.'),
      () => call('r1', 'read_attached_file', { fileId: terms.id }),
      () => finish('Done.'),
      () => finish('Hi.')
    ]);
    await env.run('Keep these terms', { textFiles: [terms] });
    await env.run('Now put the terms on a page', { mode: 'ask' });
    const later = env.adapter.requests[1];
    const replayed = later.items.slice(0, -1).map(textOf).join('\n');
    expect(replayed).toContain(
      `Keep these terms\n(Attached text file "terms.md" (fileId: ${terms.id}, ${terms.text.length} characters; read_attached_file reads it))`
    );
    expect(replayed).not.toContain('Be nice.');
    expect(editorContext(later).attachedFiles).toBeUndefined();
    // A question reads them too.
    expect(later.tools.map((t) => t.name)).toContain('read_attached_file');
    expect(resultOf(env.adapter.requests[2], 'r1')).toMatchObject({ ok: true, text: terms.text, nextOffset: null });
    // A conversation that never attached a file has nothing to read.
    const fresh = await setup([() => finish('Hi.')]);
    await fresh.run('Hello');
    expect(fresh.adapter.requests[0].tools.map((t) => t.name)).not.toContain('read_attached_file');
  });

  it('shows a small model only the start of a file, within its window, and none when the request would not fit', async () => {
    const env = await setup([() => finish('Ok.')], { contextWindowTokens: 16_000 });
    await env.run('Use this', { textFiles: [prices] });
    const shown = editorContext(env.adapter.requests[0]).attachedFiles.files[0];
    expect(shown.text.length).toBe(4000);
    expect(shown.nextOffset).toBe(4000);
  });

  it('refuses a request whose files are malformed, repeated, too many or too large, before it joins the conversation', async () => {
    const env = await setup([() => finish('Sure.')]);
    const refused = async (textFiles: unknown, message: RegExp) => {
      const r = await env.orch.send('Use this', { ...env.base, textFiles } as ChatContext);
      expect(r.ok, JSON.stringify(textFiles).slice(0, 80)).toBe(false);
      expect(r.message).toMatch(message);
    };
    await refused('x', /could not be read/);
    await refused([{ id: 'tf_x', name: 'x.png', text: 'x' }], /could not be read/);
    await refused([terms, terms], /attached twice/);
    await refused(
      [1, 2, 3, 4, 5].map((n) => ({ id: `tf_${n}`, name: `${n}.md`, text: 'x' })),
      /up to 4 text files/
    );
    await refused(
      [1, 2, 3].map((n) => ({ id: `tf_${n}`, name: `${n}.md`, text: 'x'.repeat(50 * 1024) })),
      /more than the 128 KB/
    );
    expect(env.orch.conversation?.messages ?? []).toHaveLength(0);
    expect(env.adapter.requests).toHaveLength(0);
  });

  /** A run that has read `parts` of a file, each `size` characters, one per turn, in a 16,000-token window. */
  const budgeted = (parts: Array<{ offset: number; size: number }>, evictAttached?: boolean) => {
    const items: CanonicalItem[] = [{ kind: 'user', text: 'Read the CSV' }];
    parts.forEach(({ offset, size }, i) => {
      const id = `r${i}`;
      items.push({
        kind: 'assistant',
        text: '',
        toolCalls: [{ id, name: 'read_attached_file', arguments: JSON.stringify({ fileId: prices.id, offset }) }]
      });
      items.push({
        kind: 'tool_result',
        callId: id,
        name: 'read_attached_file',
        content: JSON.stringify({
          ok: true,
          revision: 1,
          fileId: prices.id,
          name: 'prices.csv',
          chars: 60000,
          offset,
          nextOffset: offset + size,
          text: 'x'.repeat(size)
        })
      });
    });
    const r = applyContextBudget(items, {
      system: 'You edit websites.',
      tools: [],
      capabilities: { contextWindowTokens: 16000, maxOutputTokens: 2000 },
      isMutation: () => false,
      revision: 1,
      ...(evictAttached === undefined ? {} : { evictAttached })
    });
    return {
      items,
      r,
      bodies: items
        .filter((i): i is Extract<CanonicalItem, { kind: 'tool_result' }> => i.kind === 'tool_result')
        .map((i) => JSON.parse(i.content))
    };
  };

  it('lets older parts of a file go only when the request would not fit otherwise, keeping where to read them again', () => {
    const { r, bodies } = budgeted([0, 1, 2, 3, 4, 5].map((i) => ({ offset: i * 10000, size: 10000 })));
    expect(r.overflow).toBe(false);
    // The oldest part went first, with the characters it held and how to read them again; the latest stay whole.
    expect(bodies[0]).toEqual({
      ok: true,
      revision: 1,
      superseded: `read_attached_file "prices.csv" (fileId ${prices.id}), characters 0–10000 of 60000. Read this part again (offset 0) before relying on its text.`
    });
    expect(bodies.filter((b) => b.superseded).length).toBeLessThan(6);
    expect(bodies.at(-1).text).toHaveLength(10000);
    expect(bodies.at(-2).text).toHaveLength(10000);
  });

  it('keeps parts that fit together, however full the window, and never lets a shorter read stand in for a longer one', () => {
    // Past the window's hard limit, but with room to answer: every part is kept, so none has to be read again.
    const full = budgeted([0, 1, 2, 3, 4].map((i) => ({ offset: i * 10000, size: 10000 })));
    expect(full.r.overflow).toBe(false);
    expect(full.r.estimate).toBeGreaterThan(full.r.available * 0.8);
    expect(full.bodies.every((b) => typeof b.text === 'string')).toBe(true);
    // The start read again, shorter: the longer read still holds characters it did not return.
    const shorter = budgeted([
      { offset: 0, size: 10000 },
      { offset: 10000, size: 10000 },
      { offset: 0, size: 500 },
      { offset: 20000, size: 9000 },
      { offset: 29000, size: 9000 }
    ]);
    expect(shorter.bodies[0].text).toHaveLength(10000);
    // And the same part read again whole does stand in for it.
    const again = budgeted([
      { offset: 0, size: 10000 },
      { offset: 10000, size: 10000 },
      { offset: 0, size: 10000 },
      { offset: 20000, size: 9000 },
      { offset: 29000, size: 9000 }
    ]);
    expect(again.bodies[0].superseded).toMatch(/characters 0–10000/);
  });

  it('names a summarised request’s text files by ID, so they can still be read', () => {
    const ctx = { pageId: 'p', pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 };
    const summary = summarizeEarlier(
      [
        { id: 'm1', role: 'user', text: 'Keep these terms for later', time: '', context: { ...ctx, textFiles: [terms] } },
        { id: 'm2', role: 'assistant', text: 'Noted.', time: '' }
      ],
      2
    );
    expect(summaryText(summary!)).toContain(
      `The author asked: "Keep these terms for later (attached text file "terms.md" (fileId: ${terms.id}))"`
    );
  });

  it('shows less of the files when the provider refuses the first request as too long, and asks again', async () => {
    const tooLong: ModelEvent = { type: 'error', code: 'invalid_request', message: 'This request exceeds the maximum context length.' };
    const env = await setup([() => [tooLong], () => [tooLong], () => finish('Read it.')]);
    await env.run('Build a pricing table from this CSV', { textFiles: [prices] });
    const shown = env.adapter.requests.map((r) => editorContext(r).attachedFiles.files[0]);
    expect(shown.map((f) => f.text?.length ?? 0)).toEqual([24000, 6000, 0]);
    expect(shown[2].nextOffset).toBe(0);
    expect(env.orch.conversation!.messages.at(-1)?.text).toBe('Read it.');
  });

  it('keeps every part while a run still has its earlier conversation to summarise, and gives one up per provider refusal', () => {
    const six = [0, 1, 2, 3, 4, 5].map((i) => ({ offset: i * 10000, size: 10000 }));
    // Asked to keep them, the request is reported as not fitting, so the earlier conversation is summarised first.
    const kept = budgeted(six, false);
    expect(kept.r.overflow).toBe(true);
    expect(kept.bodies.every((b) => typeof b.text === 'string')).toBe(true);
    // Refused by the provider's own count: the oldest part outside the latest turns goes, one at a time.
    expect(collapseOldestAttached(kept.items, 1)).toBe(true);
    const after = kept.items
      .filter((i): i is Extract<CanonicalItem, { kind: 'tool_result' }> => i.kind === 'tool_result')
      .map((i) => JSON.parse(i.content));
    expect(after[0].superseded).toMatch(/characters 0–10000 of 60000/);
    expect(after.slice(1).every((b) => typeof b.text === 'string')).toBe(true);
    for (let n = 1; n < 4; n++) expect(collapseOldestAttached(kept.items, 1)).toBe(true);
    // The latest two turns' parts are being worked from: never given up.
    expect(collapseOldestAttached(kept.items, 1)).toBe(false);
  });

  it('asks again with an older part given up when the provider refuses a later step as too long', async () => {
    const tooLong: ModelEvent = { type: 'error', code: 'invalid_request', message: 'This request exceeds the maximum context length.' };
    const env = await setup([
      () => call('r0', 'read_attached_file', { fileId: prices.id, offset: 0, limit: 10000 }),
      () => call('r1', 'read_attached_file', { fileId: prices.id, offset: 10000, limit: 10000 }),
      () => call('r2', 'read_attached_file', { fileId: prices.id, offset: 20000, limit: 10000 }),
      () => [tooLong],
      () => finish('Read it.')
    ]);
    await env.run('What does the last row say?', { mode: 'ask', textFiles: [prices] });
    const last = env.adapter.requests.at(-1)!;
    expect(resultOf(last, 'r0').superseded).toMatch(/characters 0–10000/);
    expect(resultOf(last, 'r2').text).toHaveLength(10000);
    expect(env.orch.conversation!.messages.at(-1)?.text).toBe('Read it.');
  });
});
