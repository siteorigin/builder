/**
 * Files the assistant makes for the author to save (#1926): the tool that makes them in a question and an edit, where
 * they are kept and when they go, and Save… through the desktop chooser an automated run answers.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, ChatGeneratedFile, ChatMessage } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { toolsForRun } from '@agent/tools';
import { asksForDownload } from '@agent/downloads';
import { ProjectSession } from '../../src/main/project/session';
import {
  checkDownloadContent,
  downloadFileName,
  downloadFilter,
  MAX_DOWNLOAD_BYTES,
  readGeneratedFile,
  storedGeneratedFiles
} from '@shared/chat-downloads';
import { GENERATED_FILE_GONE, saveGeneratedFile } from '../../src/main/chat-downloads';
import { createDesktopFixtures } from '../../src/main/headless-desktop';
import { copyProjectSource } from '../../src/main/export';
import { answerOnly } from '../../src/renderer/src/lib/result';

type Turn = (req: CanonicalModelRequest) => ModelEvent[] | Promise<ModelEvent[]>;

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private turns: Turn[]) {}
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
  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    if (!turn) {
      yield { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] };
      return;
    }
    for (const ev of await turn(req)) {
      if (signal.aborted) {
        yield { type: 'error', code: 'cancelled', message: 'Canceled' };
        return;
      }
      yield ev;
    }
  }
}

const call = (id: string, name: string, args: unknown): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }]
});
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];
const lastResult = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content) as Record<string, unknown>;

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

async function setup(turns: Turn[]) {
  const dir = tempDir('so-downloads-');
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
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
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  };
  const run = async (text: string, extra: Partial<ChatContext> = {}) => {
    const r = await orch.send(text, { ...ctx, ...extra });
    expect(r.ok).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
    // Once the turn's transcript is written: the list is read after it.
    const { active } = await orch.loadConversations();
    const msg = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message as ChatMessage;
    return { result: msg.result!, conversationId: active.id, runId: r.runId! };
  };
  const chatDir = join(dir, '.siteorigin', 'sessions', 'chat');
  return { dir, chatDir, session, adapter, orch, run };
}

const CSV = 'Page,Search title,Description\nHome,Riverside Studio,"Handmade pots, from the river"\n';

describe('a generated file’s name, content and record', () => {
  it('names it by its last part, without anything a file system refuses, in its own format', () => {
    expect(downloadFileName('../reports/launch.html', 'md')).toBe('launch.md');
    expect(downloadFileName('C:\\Users\\me\\seo.csv', 'csv')).toBe('seo.csv');
    expect(downloadFileName('Launch checklist', 'md')).toBe('Launch checklist.md');
    expect(downloadFileName('Q3.2026', 'txt')).toBe('Q3.2026.txt');
    expect(downloadFileName('pages.json.exe', 'json')).toBe('pages.json.json');
    expect(downloadFileName('  .env  ', 'txt')).toBe('download.txt');
    expect(downloadFileName('a<b>:c"d|e?f*g', 'txt')).toBe('abcdefg.txt');
    expect(downloadFileName('con', 'txt')).toBe('con-file.txt');
    expect(downloadFileName('', 'csv')).toBe('download.csv');
    expect(downloadFileName('x'.repeat(300), 'md')).toBe(`${'x'.repeat(100)}.md`);
    expect(downloadFilter('json')).toEqual({ name: 'JSON file', extensions: ['json'] });
    // Windows keeps a device's name whatever follows its first dot; a long name in a wide script fits a file system.
    expect(downloadFileName('CON.sales', 'csv')).toBe('CON-file.csv');
    expect(downloadFileName('CON.sales.2026', 'csv')).toBe('CON-file.sales.2026.csv');
    expect(Buffer.byteLength(downloadFileName('文'.repeat(100), 'md'))).toBeLessThanOrEqual(210);
  });

  it('reads back every name it makes as the same name', () => {
    for (const raw of [
      `CON.${'x'.repeat(96)}`,
      'Cafe?\u0301 menu',
      'CON.sales.csv',
      '文'.repeat(100),
      '../a.b.html',
      'Q3.2026',
      'x'.repeat(300),
      ' .hidden. ',
      'aux'
    ]) {
      const name = downloadFileName(raw, 'csv');
      expect(readGeneratedFile({ id: 'gf_a1', name, format: 'csv', bytes: 3 }), `${raw} → ${name}`).not.toBeNull();
    }
  });

  it('keeps text exactly, and refuses empty, binary, oversized and broken JSON content', () => {
    expect(checkDownloadContent(CSV, 'csv')).toEqual({ bytes: Buffer.byteLength(CSV) });
    expect(checkDownloadContent('héllo — ✓', 'txt')).toEqual({ bytes: Buffer.byteLength('héllo — ✓') });
    expect(checkDownloadContent('   ', 'md')).toHaveProperty('error');
    expect(checkDownloadContent('a\u0000b', 'txt')).toHaveProperty('error');
    expect(checkDownloadContent('\uD83D', 'txt')).toHaveProperty('error');
    expect(checkDownloadContent('é'.repeat(MAX_DOWNLOAD_BYTES / 2 + 1), 'txt')).toHaveProperty('error');
    expect(checkDownloadContent('{"a":', 'json')).toHaveProperty('error');
    expect(checkDownloadContent('{"a":', 'txt')).toEqual({ bytes: 5 });
  });

  it('reads back only a record it could have made', () => {
    const f = { id: 'gf_abc123', name: 'seo.csv', format: 'csv', bytes: 10 };
    expect(readGeneratedFile(f)).toEqual(f);
    expect(readGeneratedFile({ ...f, format: 'html', name: 'seo.html' })).toBeNull();
    expect(readGeneratedFile({ ...f, name: '../seo.csv' })).toBeNull();
    expect(readGeneratedFile({ ...f, id: '../../x' })).toBeNull();
    expect(readGeneratedFile({ ...f, bytes: 0 })).toBeNull();
    expect(readGeneratedFile({ ...f, bytes: MAX_DOWNLOAD_BYTES + 1 })).toBeNull();
    expect(readGeneratedFile({ ...f, bytes: 1.5 })).toBeNull();
    expect(storedGeneratedFiles([f, null, 'x'])).toEqual([f]);
  });

  it('is offered when a request asks for a file to save, and not otherwise', () => {
    for (const t of [
      'Give me a launch readiness checklist I can download',
      'Export all pages and their search titles and descriptions as a CSV',
      'Generate a Markdown copy deck of every page on the site',
      'Export the Team collection records as JSON',
      'Save it as a text file',
      'Attach a launch checklist to your reply',
      'Give me a file I can send to the client'
    ])
      expect(asksForDownload(t), t).toBe(true);
    for (const t of [
      'Make the hero heading bigger',
      'What are the studio hours?',
      'Add a contact page',
      'Proofread this post and file it under Events too.'
    ])
      expect(asksForDownload(t), t).toBe(false);
    const caps = {
      toolCalling: 'native',
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
    const state = createStarterState('business', 'Test', false);
    const names = (o: Partial<Parameters<typeof toolsForRun>[0]>) =>
      toolsForRun({ state, selection: null, capabilities: caps, codeEnabled: false, definitionOps: false, ...o }).tools.map((t) => t.name);
    expect(names({ ask: true, downloadRequest: true })).toContain('create_download');
    expect(names({ downloadRequest: true })).toContain('create_download');
    expect(names({ downloadRequest: true, focused: true })).toContain('create_download');
    expect(names({ ask: true })).not.toContain('create_download');
    expect(names({})).not.toContain('create_download');
    // Create component builds a component, and nothing else.
    expect(names({ downloadRequest: true, task: 'component' })).not.toContain('create_download');
    // A collaborator's turn has nowhere to offer it.
    expect(names({ downloadRequest: true, delegated: true })).not.toContain('create_download');
  });
});

describe('a file made by a run (#1926)', () => {
  it('a question makes one: kept privately with its conversation, named on the result, and nothing to undo', async () => {
    const { session, chatDir, dir, adapter, run } = await setup([
      () => [call('d1', 'create_download', { filename: 'search listings.csv', format: 'csv', content: CSV })],
      () => finish('Here is a CSV of every page’s search title and description.')
    ]);
    const revision = session.revision;
    const { result, conversationId } = await run('Export all pages and their search titles and descriptions as a CSV', { mode: 'ask' });
    expect(adapter.requests[0].tools.map((t) => t.name)).toContain('create_download');
    expect(lastResult(adapter.requests[1])).toMatchObject({
      ok: true,
      name: 'search listings.csv',
      format: 'csv',
      bytes: Buffer.byteLength(CSV)
    });
    expect(result).toMatchObject({ status: 'no-changes', ask: true, changes: [], canUndo: false });
    expect(result.files).toHaveLength(1);
    const file = result.files![0];
    expect(file).toEqual({
      id: expect.stringMatching(/^gf_[a-z0-9]+$/),
      name: 'search listings.csv',
      format: 'csv',
      bytes: Buffer.byteLength(CSV)
    });
    // Read as an answer, with its file offered on it.
    expect(answerOnly(result, false)).toBe(true);
    // Its bytes exactly, in the conversation's own folder under .siteorigin; the transcript names it, never its text.
    expect(readFileSync(join(chatDir, conversationId, 'files', `${file.id}.csv`), 'utf8')).toBe(CSV);
    const transcript = readFileSync(join(chatDir, `${conversationId}.json`), 'utf8');
    expect(transcript).not.toContain('Handmade pots');
    expect((JSON.parse(transcript) as { messages: ChatMessage[] }).messages.at(-1)?.result?.files).toEqual([file]);
    expect(readdirSync(join(dir, 'static')).join()).not.toMatch(/csv/);
    // The site and its history are untouched.
    expect(session.revision).toBe(revision);
    expect(session.historyInfo().entries).toHaveLength(0);
  });

  it('an edit makes one beside its change: Undo takes back the change, and the file stays', async () => {
    let env!: Awaited<ReturnType<typeof setup>>;
    env = await setup([
      () => [call('d1', 'create_download', { filename: 'checklist', format: 'md', content: '# Launch\n\n- [ ] Check links\n' })],
      () => [call('e1', 'update_site_brand', { siteName: 'Riverside Studio' })],
      () => finish('Renamed the site, and made a launch checklist.')
    ]);
    const { result, conversationId, runId } = await env.run(
      'Rename the site to Riverside Studio and give me a launch checklist I can download'
    );
    expect(result.status).toBe('completed');
    expect(result.canUndo).toBe(true);
    expect(result.files?.map((f) => f.name)).toEqual(['checklist.md']);
    expect(answerOnly(result, false)).toBe(false);
    const found = await env.orch.generatedFile(conversationId, result.files![0].id);
    expect(found?.file).toEqual(result.files![0]);
    expect(readFileSync(found!.source, 'utf8')).toBe('# Launch\n\n- [ ] Check links\n');
    // Undo takes back the change; the file is the author's, and stays.
    expect(env.session.state.site.name).toBe('Riverside Studio');
    expect(await env.orch.undoTurn(runId)).toMatchObject({ ok: true });
    expect(env.session.state.site.name).not.toBe('Riverside Studio');
    expect((await env.orch.generatedFile(conversationId, result.files![0].id))?.file).toEqual(result.files![0]);
  });

  it('a conversation that made one goes on offering it, and never reads one through a link', async () => {
    const env = await setup([
      () => [call('d1', 'create_download', { filename: 'seo', format: 'csv', content: CSV })],
      () => finish('Here it is.'),
      () => [call('d2', 'create_download', { filename: 'seo-fr', format: 'csv', content: CSV })],
      () => finish('And the French one.')
    ]);
    const first = await env.run('Export the pages as a CSV', { mode: 'ask' });
    const second = await env.run('Make another one for the French pages', { mode: 'ask' });
    expect(env.adapter.requests[2].tools.map((t) => t.name)).toContain('create_download');
    expect(second.result.files?.map((f) => f.name)).toEqual(['seo-fr.csv']);
    // Its folder swapped for a link that leads into the site: nothing is read from it.
    const files = join(env.chatDir, first.conversationId, 'files');
    const away = join(env.dir, 'static', 'linked');
    renameSync(files, away);
    symlinkSync(away, files);
    expect(await env.orch.generatedFile(first.conversationId, first.result.files![0].id)).toBeNull();
    // Nor through a link further up: the whole chat folder moved into the site, and linked back.
    const chat = env.chatDir;
    const moved = join(env.dir, 'static', 'chat-linked');
    renameSync(chat, moved);
    symlinkSync(moved, chat);
    expect(existsSync(join(chat, second.conversationId, 'files', `${second.result.files![0].id}.csv`))).toBe(true);
    expect(await env.orch.generatedFile(second.conversationId, second.result.files![0].id)).toBeNull();
    // Deleting the conversation never removes whatever the link leads to.
    await env.orch.deleteConversation(second.conversationId);
    expect(existsSync(join(moved, second.conversationId, 'files', `${second.result.files![0].id}.csv`))).toBe(true);
  });

  it('writes no file through a link to the site', async () => {
    const env = await setup([
      () => [call('d1', 'create_download', { filename: 'secret', format: 'txt', content: 'PRIVATE' })],
      () => finish('Made it.')
    ]);
    // The chat folder is a link into the site's static files before the run saves anything.
    const inside = join(env.dir, 'static', 'chat-linked');
    mkdirSync(inside, { recursive: true });
    mkdirSync(join(env.dir, '.siteorigin', 'sessions'), { recursive: true });
    symlinkSync(inside, env.chatDir);
    const { result } = await env.run('Save it as a text file', { mode: 'ask' });
    expect(result.files).toBeUndefined();
    expect(result.checks?.some((c) => c.status === 'issue' && /could not be kept/.test(c.text))).toBe(true);
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    expect(walk(inside).some((p) => readFileSync(p, 'utf8') === 'PRIVATE')).toBe(false);
  });

  it('the same name asked for twice keeps the newer file; a fifth, or broken JSON, is refused', async () => {
    const env = await setup([
      () => [call('d1', 'create_download', { filename: 'a', format: 'txt', content: 'one' })],
      () => [call('d2', 'create_download', { filename: 'a', format: 'txt', content: 'two' })],
      () => [call('d3', 'create_download', { filename: 'b', format: 'txt', content: 'b' })],
      () => [call('d4', 'create_download', { filename: 'c', format: 'txt', content: 'c' })],
      () => [call('d5', 'create_download', { filename: 'd', format: 'txt', content: 'd' })],
      () => [call('d6', 'create_download', { filename: 'e', format: 'txt', content: 'e' })],
      () => [call('d7', 'create_download', { filename: 'f', format: 'json', content: '{' })],
      () => finish('Made the files.')
    ]);
    // Broken JSON is refused for what it is, before any limit is reached.
    const json = await setup([
      () => [call('j1', 'create_download', { filename: 'f', format: 'json', content: '{' })],
      () => finish('No file.')
    ]);
    const refused = await json.run('Export it as JSON', { mode: 'ask' });
    expect(lastResult(json.adapter.requests[1])).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('not valid JSON') }
    });
    expect(refused.result.files).toBeUndefined();
    const { result, conversationId } = await env.run('Export these as text files', { mode: 'ask' });
    expect(lastResult(env.adapter.requests[6])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(lastResult(env.adapter.requests[7])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(result.files?.map((f) => f.name)).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
    const a = result.files![0];
    expect(readFileSync(join(env.chatDir, conversationId, 'files', `${a.id}.txt`), 'utf8')).toBe('two');
    expect(readdirSync(join(env.chatDir, conversationId, 'files'))).toHaveLength(4);
  });

  it('a stopped run keeps no file', async () => {
    let orch!: Orchestrator;
    const env = await setup([
      () => [call('d1', 'create_download', { filename: 'notes', format: 'txt', content: 'notes' })],
      () => {
        orch.stop();
        return finish('Stopped.');
      }
    ]);
    orch = env.orch;
    const { result, conversationId } = await env.run('Export my notes as a text file', { mode: 'ask' });
    expect(result.status).toBe('cancelled');
    expect(result.files).toBeUndefined();
    expect(existsSync(join(env.chatDir, conversationId))).toBe(false);
  });

  it('is not offered, and cannot be made, when the request does not ask for a file', async () => {
    const env = await setup([() => [call('d1', 'create_download', { filename: 'x', format: 'txt', content: 'x' })], () => finish('Done.')]);
    const { result } = await env.run('What are the studio hours?', { mode: 'ask' });
    expect(env.adapter.requests[0].tools.map((t) => t.name)).not.toContain('create_download');
    expect(result.files).toBeUndefined();
  });

  it('goes when its conversation is deleted, and every one goes when the history is cleared', async () => {
    const env = await setup([
      () => [call('d1', 'create_download', { filename: 'one', format: 'md', content: '# One' })],
      () => finish('One.'),
      () => [call('d2', 'create_download', { filename: 'two', format: 'md', content: '# Two' })],
      () => finish('Two.')
    ]);
    const first = await env.run('Give me a Markdown file', { mode: 'ask' });
    await env.orch.newConversation();
    const second = await env.run('Give me another Markdown file', { mode: 'ask' });
    expect(first.conversationId).not.toBe(second.conversationId);
    expect(existsSync(join(env.chatDir, first.conversationId, 'files'))).toBe(true);
    await env.orch.deleteConversation(first.conversationId);
    expect(existsSync(join(env.chatDir, first.conversationId))).toBe(false);
    expect(await env.orch.generatedFile(first.conversationId, first.result.files![0].id)).toBeNull();
    // The other conversation's file is still there, and found only in its own conversation.
    expect(existsSync(join(env.chatDir, second.conversationId, 'files', `${second.result.files![0].id}.md`))).toBe(true);
    expect(await env.orch.generatedFile(first.conversationId, second.result.files![0].id)).toBeNull();
    await env.orch.clearHistory();
    expect(existsSync(join(env.chatDir, second.conversationId))).toBe(false);
  });

  it('never reaches an exported site', async () => {
    const env = await setup([
      () => [call('d1', 'create_download', { filename: 'secret', format: 'txt', content: 'PRIVATE-SENTINEL' })],
      () => finish('Made it.')
    ]);
    const { result } = await env.run('Save it as a text file', { mode: 'ask' });
    // The file was made, and holds the sentinel.
    expect(
      readFileSync((await env.orch.generatedFile((await env.orch.loadConversations()).active.id, result.files![0].id))!.source, 'utf8')
    ).toBe('PRIVATE-SENTINEL');
    const out = tempDir('so-downloads-export-');
    await copyProjectSource(env.dir, out);
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    expect(walk(out).some((p) => readFileSync(p).includes('PRIVATE-SENTINEL'))).toBe(false);
  });
});

describe('Save… for a generated file, through the desktop chooser', () => {
  const FILE: ChatGeneratedFile = { id: 'gf_abc123', name: 'seo.csv', format: 'csv', bytes: Buffer.byteLength(CSV) };

  function harness(
    opts: {
      open?: () => boolean;
      file?: ChatGeneratedFile | null;
      write?: (path: string, data: Buffer, fresh: boolean) => Promise<'written' | 'closed' | 'exists'>;
    } = {}
  ) {
    const writes: Array<{ path: string; fresh: boolean }> = [];
    const revealable: string[] = [];
    const store = tempDir('so-downloads-store-');
    const project = tempDir('so-downloads-project-');
    const out = tempDir('so-downloads-out-');
    const source = join(store, 'gf_abc123.csv');
    writeFileSync(source, CSV);
    const desktop = createDesktopFixtures();
    // The editor window the chooser opens over, as main shows it.
    desktop.windows.opened(1);
    const win = { id: 1 };
    const file = opts.file === undefined ? FILE : opts.file;
    const save = () =>
      saveGeneratedFile({
        find: async () => (file ? { file, source } : null),
        choose: async (options) => {
          const r = await desktop.dialog.showSaveDialog(win, options);
          return r.canceled || !r.filePath ? null : r.filePath;
        },
        documents: '/Users/author/Documents',
        projectDir: project,
        isInside: (dir, path) => path.startsWith(dir),
        stillOpen: opts.open ?? (() => true),
        write: async (path, data, fresh) => {
          writes.push({ path, fresh });
          if (opts.write) return opts.write(path, data, fresh);
          writeFileSync(path, data, { flag: fresh ? 'wx' : 'w' });
          return 'written';
        },
        saved: (path) => revealable.push(path)
      });
    const saves = () =>
      desktop.fixtures.events().entries.filter((e) => e.type === 'chooser' && e.dialog === 'save') as unknown as Array<{
        defaultPath: string | null;
        title: string | null;
        filters?: unknown;
        outcome: string;
      }>;
    return { desktop, save, saves, source, project, out, writes, revealable };
  }

  it('offers its name in Documents with its format, and saves its exact bytes where chosen', async () => {
    const h = harness();
    h.desktop.fixtures.setAnswers([{ dialog: 'save', path: join(h.out, 'listings.csv') }]);
    const r = await h.save();
    expect(r).toEqual({ ok: true, path: join(h.out, 'listings.csv'), message: 'Saved “listings.csv”.' });
    expect(readFileSync(join(h.out, 'listings.csv'), 'utf8')).toBe(CSV);
    const [e] = h.saves();
    expect(e.defaultPath).toBe(join('/Users/author/Documents', 'seo.csv'));
    expect(e.title).toBe('Save seo.csv');
    expect(e.filters).toEqual([{ name: 'CSV file', extensions: ['csv'] }]);
    expect(e.outcome).toBe('chosen');
    // The name the chooser confirmed is replaced, and the copy may be shown in its folder.
    expect(h.writes).toEqual([{ path: join(h.out, 'listings.csv'), fresh: false }]);
    expect(h.revealable).toEqual([join(h.out, 'listings.csv')]);
  });

  it('says nothing when the chooser is closed', async () => {
    const h = harness();
    h.desktop.fixtures.setAnswers([{ dialog: 'save', cancel: true }]);
    expect(await h.save()).toEqual({ ok: false });
    expect(h.saves().map((e) => e.outcome)).toEqual(['cancelled']);
    expect(h.writes).toEqual([]);
  });

  it('gives a name typed without an extension its format’s, never over a file already there', async () => {
    const h = harness();
    h.desktop.fixtures.setAnswers([{ dialog: 'save', path: join(h.out, 'listings') }]);
    expect(await h.save()).toMatchObject({ ok: true, path: join(h.out, 'listings.csv') });
    expect(h.writes).toEqual([{ path: join(h.out, 'listings.csv'), fresh: true }]);
    writeFileSync(join(h.out, 'listings.csv'), 'theirs');
    h.desktop.fixtures.setAnswers([{ dialog: 'save', path: join(h.out, 'listings') }]);
    expect(await h.save()).toEqual({ ok: false, message: '“listings.csv” is already there. Save again and choose another name.' });
    expect(readFileSync(join(h.out, 'listings.csv'), 'utf8')).toBe('theirs');
    expect(existsSync(join(h.out, 'listings'))).toBe(false);
    // One that arrives between the check and the write is not replaced either.
    const late = harness({ write: async () => 'exists' });
    late.desktop.fixtures.setAnswers([{ dialog: 'save', path: join(late.out, 'notes') }]);
    expect(await late.save()).toEqual({ ok: false, message: '“notes.csv” is already there. Save again and choose another name.' });
    expect(late.revealable).toEqual([]);
  });

  it('never writes into the project folder', async () => {
    const h = harness();
    h.desktop.fixtures.setAnswers([{ dialog: 'save', path: join(h.project, 'seo.csv') }]);
    expect(await h.save()).toEqual({ ok: false, message: 'Choose a location outside the project folder.' });
    expect(existsSync(join(h.project, 'seo.csv'))).toBe(false);
  });

  it('says a file that is gone, changed or a link is no longer available, before or after the chooser', async () => {
    const gone = harness({ file: null });
    expect(await gone.save()).toEqual({ ok: false, message: GENERATED_FILE_GONE });
    // Said before any chooser opens.
    expect(gone.saves()).toEqual([]);
    const changed = harness();
    writeFileSync(changed.source, `${CSV}more`);
    changed.desktop.fixtures.setAnswers([{ dialog: 'save', path: join(changed.out, 'a.csv') }]);
    expect(await changed.save()).toEqual({ ok: false, message: GENERATED_FILE_GONE });
    const linked = harness();
    const elsewhere = join(linked.out, 'other.csv');
    writeFileSync(elsewhere, CSV);
    rmSync(linked.source);
    symlinkSync(elsewhere, linked.source);
    linked.desktop.fixtures.setAnswers([{ dialog: 'save', path: join(linked.out, 'b.csv') }]);
    expect(await linked.save()).toEqual({ ok: false, message: GENERATED_FILE_GONE });
    expect(existsSync(join(linked.out, 'b.csv'))).toBe(false);
  });

  it('says the project closed when it closed as the copy was put in place', async () => {
    const h = harness({ write: async () => 'closed' });
    h.desktop.fixtures.setAnswers([{ dialog: 'save', path: join(h.out, 'late.csv') }]);
    expect(await h.save()).toEqual({ ok: false, message: 'The project was closed before the file was saved.' });
    expect(h.revealable).toEqual([]);
  });

  it('saves nothing once the project has closed', async () => {
    let open = true;
    const h = harness({ open: () => open });
    h.desktop.fixtures.setAnswers([{ dialog: 'save', path: join(h.out, 'late.csv') }]);
    const choosing = h.save();
    open = false;
    expect(await choosing).toMatchObject({ ok: false });
    expect(existsSync(join(h.out, 'late.csv'))).toBe(false);
  });
});
