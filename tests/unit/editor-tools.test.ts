/**
 * Chat can step the editor's History and change its preview controls (#1405): "Undo my last change" takes the same step
 * the toolbar's Undo does, recorded as the author's, and "Switch to phone view in dark colors" changes the toolbar's
 * width and colors, in a question too, without a revision or a History step.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import type { PreviewControlResult, PreviewControlSettings } from '@shared/preview-control';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { BUILDER_TOPICS, builderHelp, inlineBuilderHelp } from '@agent/builder-help';
import { askDestination, Orchestrator, type RunDelegation } from '@agent/orchestrator';
import { asksAboutStopping, asksForHistory, asksForPreview, asksToShowPage, asksToStep, toolsForRun } from '@agent/tools';
import type { AgentModelAdapter, CanonicalItem, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { VIEWPORT_PRESETS } from '@shared/styles';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function sessionFor(change?: (state: ProjectState) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'so-editor-tools-'));
  dirs.push(dir);
  const state = structuredClone(createStarterState('business', 'Studio', false));
  change?.(state);
  return ProjectSession.create(dir, state);
}

/** The author renames Home, as the editor would: their own History step. */
const rename = (session: ProjectSession, title: string) =>
  session.apply(
    { operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title }] },
    { label: `Rename Home to ${title}`, source: 'user' }
  );
const homeTitle = (session: ProjectSession) => session.state.pages[session.state.site.homePageId].title;

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 200000,
      maxOutputTokens: 32000
    } as ModelCapabilities;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : finish('Done.')) yield ev;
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
const resultOf = (adapter: FakeAdapter, callId: string) => {
  for (const req of adapter.requests) {
    const item = req.items.find((i) => i.kind === 'tool_result' && i.callId === callId) as
      Extract<CanonicalItem, { kind: 'tool_result' }> | undefined;
    if (item) return JSON.parse(item.content) as Record<string, any>;
  }
  throw new Error(`no result for ${callId}`);
};

/** The editor as the renderer answers set_preview: the controls it now shows. */
function fakeEditor() {
  const asked: PreviewControlSettings[] = [];
  const controlPreview = async (s: PreviewControlSettings): Promise<PreviewControlResult> => {
    asked.push(s);
    const changed = Object.keys(s).map((k) => (k === 'pageId' ? 'page' : k)) as Array<'viewport'>;
    return {
      now: {
        width: VIEWPORT_PRESETS[s.viewport ?? 'desktop'],
        preset: s.viewport ?? 'desktop',
        scheme: s.scheme ?? 'system',
        mode: s.mode ?? 'edit',
        darkPalette: true,
        ...(s.pageId ? { page: { id: s.pageId, title: 'Page', route: '/' } } : {})
      },
      changed,
      refused: []
    };
  };
  return { asked, controlPreview };
}

function runner(
  session: ProjectSession,
  turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>,
  extra: Partial<ConstructorParameters<typeof Orchestrator>[0]> = {}
) {
  const adapter = new FakeAdapter(turns);
  const events: AiEvent[] = [];
  const editor = fakeEditor();
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: () => undefined,
    codeEnabled: async () => false,
    controlPreview: editor.controlPreview,
    ...extra
  });
  const home = session.state.pages[session.state.site.homePageId];
  const ctx: ChatContext = { pageId: home.id, pageTitle: home.title, selection: null, selectionLabel: null, viewport: 1280 };
  const run = async (text: string, over: Partial<ChatContext> = {}, delegation?: RunDelegation) => {
    const r = await orch.send(text, { ...ctx, ...over }, undefined, undefined, delegation);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    while (orch.busy) await new Promise((res) => setTimeout(res, 5));
    return [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message?.result;
  };
  return { adapter, orch, run, editor, events };
}

describe('ProjectSession.stepHistoryForRun', () => {
  it("undoes the author's last change for a run that changed nothing, as the author's own step, and goes on holding the project from there", async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const entries = session.historyInfo().entries.length;
    expect(await session.beginRun('run_a')).toBeNull();
    const r = await session.stepHistoryForRun('run_a', 'undo', 1);
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(r.label).toBe('Rename Home to Welcome');
    expect(homeTitle(session)).toBe('Home');
    // Nothing is added to History and nothing taken from it, and the run holds the project from where the step left it
    // (#2012): the toolbar offers neither Undo nor Redo until it finishes.
    expect(session.historyInfo().entries.length).toBe(entries);
    expect(session.activeRun).toMatchObject({ id: 'run_a', startRevision: session.revision, stepped: true });
    expect(session.runChanged()).toBe(false);
    expect(session.historyInfo().canRedo).toBe(false);
    // Its marker names nothing: a crash now restores nothing, the step included.
    expect(JSON.parse(readFileSync(session.local('sessions', 'active-run.json'), 'utf8'))).toEqual({ id: 'run_a', paths: {} });
    // Finished with nothing changed after the step, it lets go: the step can be redone, from the toolbar too.
    expect(await session.completeRun('AI (no changes)')).toBe(false);
    expect(session.activeRun).toBeNull();
    expect(existsSync(session.local('sessions', 'active-run.json'))).toBe(false);
    expect(session.historyInfo().canRedo).toBe(true);
    const redo = await session.redo();
    expect(redo.ok).toBe(true);
    expect(homeTitle(session)).toBe('Welcome');
  });

  it('keeps a step that was saved when something after the save throws, going on from where it left the project', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    await session.beginRun('run_t');
    session.once('history', () => {
      throw new Error('a listener failed');
    });
    const r = await session.stepHistoryForRun('run_t', 'undo', 1);
    expect(r).toMatchObject({ ok: true, label: 'Rename Home to Welcome' });
    // Its rollback restores the checkpoint the step left, never Welcome under a cursor that says it is undone.
    expect(session.activeRun).toMatchObject({ id: 'run_t', stepped: true });
    await session.abortRun();
    expect(homeTitle(session)).toBe('Home');
    expect((await session.redo()).ok).toBe(true);
    expect(homeTitle(session)).toBe('Welcome');
  });

  it("records a change made after the step as the run's own History entry, which its rollback alone takes back (#2012)", async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const entries = session.historyInfo().entries.length;
    const aiRename = (title: string) =>
      session.apply(
        { operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title }] },
        { label: 'AI', source: 'ai', runId: 'run_f', history: false }
      );
    await session.beginRun('run_f');
    expect((await session.stepHistoryForRun('run_f', 'undo', 1)).ok).toBe(true);
    // One step per run, though it changed nothing since.
    const again = await session.stepHistoryForRun('run_f', 'redo', 1);
    expect(again.error?.code).toBe('CONFLICT');
    expect(again.error?.message).toMatch(/already stepped History once/);
    expect(homeTitle(session)).toBe('Home');
    expect((await aiRename('Start here')).ok).toBe(true);
    // Nor once it has changed the site.
    expect((await session.stepHistoryForRun('run_f', 'redo', 1)).error?.code).toBe('CONFLICT');
    // Stopped: only the change after the step goes, and the undone rename can still be redone.
    expect((await session.abortRun()).restored).toBe(true);
    expect(homeTitle(session)).toBe('Home');
    expect(session.historyInfo().canRedo).toBe(true);
    expect(session.historyInfo().entries.length).toBe(entries);
    expect(existsSync(session.local('sessions', 'active-run.json'))).toBe(false);
    // Kept: the change is the run's entry, after the step, leaving the undone rename no longer redoable.
    await session.beginRun('run_f');
    expect((await session.stepHistoryForRun('run_f', 'redo', 1)).ok).toBe(true);
    expect(homeTitle(session)).toBe('Welcome');
    expect((await aiRename('Start here')).ok).toBe(true);
    expect(await session.completeRun('AI: Start here')).toBe(true);
    const h = session.historyInfo();
    expect(h.entries.length).toBe(entries + 1);
    expect(h.entries.at(-1)).toMatchObject({ label: 'AI: Start here', runId: 'run_f' });
    expect(h.canRedo).toBe(false);
    // Undo on the turn takes back the change after the step, and only that.
    expect((await session.undoGroup('run_f')).ok).toBe(true);
    expect(homeTitle(session)).toBe('Welcome');
  });

  it('refuses once the project moved on from where the run started, though the run itself changed nothing', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    await session.beginRun('run_s');
    // As a save of the author's while the run waited moves it (saveWhileAsking rebases the checkpoint with it).
    (session as unknown as { revision: number }).revision += 1;
    const r = await session.stepHistoryForRun('run_s', 'undo', 1);
    expect(r.error?.code).toBe('STALE_REVISION');
    expect(homeTitle(session)).toBe('Welcome');
    expect(session.activeRun?.id).toBe('run_s');
  });

  it('takes several steps at once, and refuses more than History has', async () => {
    const session = await sessionFor();
    await rename(session, 'One');
    await rename(session, 'Two');
    await session.beginRun('run_b');
    const tooMany = await session.stepHistoryForRun('run_b', 'undo', 5);
    expect(tooMany.ok).toBe(false);
    expect(tooMany.error?.code).toBe('INVALID_ARGUMENT');
    expect((await session.stepHistoryForRun('run_b', 'redo', 1)).error?.message).toBe('Nothing to redo.');
    // Refused before anything was written: the run still holds the project.
    expect(session.activeRun?.id).toBe('run_b');
    const r = await session.stepHistoryForRun('run_b', 'undo', 2);
    expect(r.ok).toBe(true);
    expect(homeTitle(session)).toBe('Home');
  });

  it('refuses a run that already changed the site, another run, and nothing to undo, changing nothing', async () => {
    const session = await sessionFor();
    await session.beginRun('run_c');
    expect((await session.stepHistoryForRun('run_c', 'undo', 1)).error?.code).toBe('INVALID_ARGUMENT');
    expect(session.activeRun?.id).toBe('run_c');
    expect((await session.stepHistoryForRun('run_other', 'undo', 1)).error?.code).toBe('CONFLICT');
    await session.apply(
      { operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'By the AI' }] },
      { label: 'AI', source: 'ai', runId: 'run_c', history: false }
    );
    const r = await session.stepHistoryForRun('run_c', 'undo', 1);
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('CONFLICT');
    expect(homeTitle(session)).toBe('By the AI');
    expect(session.activeRun?.id).toBe('run_c');
  });
});

describe('Chat explains how to stop a request and recover (#2751)', () => {
  const constrained = { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_768 };
  const native = { toolCalling: 'native' as const, contextWindowTokens: 200000 };
  it.each([
    ['a question', 'ask', native, {}],
    ['a question to a constrained local model', 'ask', constrained, {}],
    ['an edit', 'edit', native, {}],
    ["a small local model's edit, offered neither editor tool", 'edit', constrained, { controlPreview: undefined }]
  ] as const)(
    'tells %s that Stop and keep keeps an edit’s changes and Stop and undo reverts them, apart from recovery afterwards',
    async (_name, mode, capabilities, extra) => {
      const session = await sessionFor();
      const { adapter, run } = runner(session, [() => finish('Click Stop and undo while it runs.')], extra);
      const base = adapter.capabilities.bind(adapter);
      adapter.capabilities = () => ({ ...base(), ...capabilities });
      await run('Explain how I can stop a running request and recover changes', { mode });
      const system = adapter.requests[0].system.replace(/\s+/g, ' ');
      expect(system).toContain(
        'Stop and keep, which ends it and keeps the changes it has finished as one step to undo, once they are checked'
      );
      expect(system).toContain('Stop and undo, which cancels it and reverts the changes it has already made');
      expect(system).toContain('A question, which changes nothing on the site, has plain Stop');
      expect(system).toMatch(
        /Once a request has finished: Undo all .*Undo beside one of the changes.*Review in history.*Undo in the toolbar.*Saved versions/
      );
      expect(system).toContain('Stop capture, which keeps them');
      expect(system).toContain('asking how is not asking you to undo');
    }
  );

  it.each([
    ['a focused edit that does not ask', 'edit', constrained, false],
    ['a focused question that does not ask', 'ask', constrained, false],
    ["a larger model's edit that does not ask", 'edit', native, true],
    ["a larger model's question that does not ask", 'ask', native, true]
  ] as const)('keeps a small window for the request: %s', async (_name, mode, capabilities, told) => {
    const session = await sessionFor();
    const { adapter, run } = runner(session, [() => finish('Hello.')]);
    const base = adapter.capabilities.bind(adapter);
    adapter.capabilities = () => ({ ...base(), ...capabilities });
    await run('Add a section about our non-stop support', { mode });
    expect(adapter.requests[0].system.includes('Stop and undo')).toBe(told);
  });

  it('tells a model offered step_history that asking how to undo is only a question', async () => {
    const session = await sessionFor();
    const { adapter, run } = runner(session, [() => finish('Use Undo in the toolbar.')]);
    await run('How do I undo my last change?', { mode: 'edit' });
    expect(adapter.requests[0].system).toContain('asking how to is only a question), call step_history first');
  });

  it('knows a question about stopping or recovering from a request that only uses the words', () => {
    for (const text of [
      'Explain how I can stop a running request and recover changes',
      'What happens if I cancel this?',
      'Can I undo what you did?',
      'How do I roll back your edits?',
      'How do I recover my old page?',
      'How do I restore a saved version?',
      'Can you abort halfway?',
      'What if it is interrupted?',
      'Will that be reverted?'
    ])
      expect(asksAboutStopping(text), text).toBe(true);
    for (const text of [
      'Add a section about our non-stop support',
      'Undo my last change',
      'Add a Cancel button to the booking form',
      'How much should the plans cost?',
      'Rename this heading to “How to stop spam”.',
      'Rename this heading to "What we restore"',
      'Can you shorten @[Cancel](page:pg_cancel)?'
    ])
      expect(asksAboutStopping(text), text).toBe(false);
  });
});

describe('A question about reviewing with others is grounded in what SiteOrigin Studio offers (#2779)', () => {
  const constrained = { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_768 };
  const native = { toolCalling: 'native' as const, contextWindowTokens: 200000 };
  const systemFor = async (text: string, mode: 'ask' | 'edit', capabilities: Partial<ModelCapabilities>) => {
    const session = await sessionFor();
    const { adapter, run } = runner(session, [() => finish('Here is how it works.')]);
    const base = adapter.capabilities.bind(adapter);
    adapter.capabilities = () => ({ ...base(), ...capabilities });
    await run(text, { mode });
    return adapter.requests[0].system.replace(/\s+/g, ' ');
  };

  it.each([
    ['a question', native],
    ['a question to a constrained local model', constrained]
  ] as const)(
    'tells %s that the offline review sheet is read-only pictures with no annotation or feedback import',
    async (_name, capabilities) => {
      const system = await systemFor(
        'Explain which review work is available while the host is closed, and how an offline Client Review file differs. Do not restart or publish.',
        'ask',
        capabilities
      );
      expect(system).toMatch(/static, read-only set of (page )?pictures/);
      expect(system).toMatch(/text( where it was captured,)? and the edition('s)? ID/);
      expect(system).toMatch(/has no (way to comment, mark up or )?annotat/);
      expect(system).toMatch(
        /SiteOrigin Studio imports no feedback file and nothing syncs back|nothing syncs back and SiteOrigin Studio imports no feedback file/
      );
      expect(system).toMatch(
        /reply outside SiteOrigin Studio \(email or a message\), quoting the edition ID|send their feedback outside SiteOrigin Studio \(an email or a message\), quoting the edition ID/
      );
      expect(system).toMatch(
        /live session(, started from Share,| \(Share\)) runs only while the host has the project open (in SiteOrigin Studio )?(with|and) the session running/
      );
    }
  );

  it('tells a larger model when a live session ends, and that capturing an edition is not saving its sheet', async () => {
    const system = await systemFor('Explain which review work is available while the host is closed.', 'ask', native);
    expect(system).toContain("it ends when the host ends it, closes the project or the session's time runs out");
    expect(system).toContain(
      'kept in the project; saving it as an HTML review sheet is a separate step: the Save as one file button on the edition in Client review'
    );
    expect(system).toContain("The pictured site's links, menus and forms do not work in it, it never changes after it is captured");
  });

  it.each([
    ['a question', native],
    ['a question to a constrained local model', constrained]
  ] as const)(
    "tells %s that copy editors have no AI and guest AI is a collaborator's, when the host allows it",
    async (_name, capabilities) => {
      const system = await systemFor(
        "Explain this guest's (Copy editor) editing and AI permissions in our live session, and what remains host-only. Do not edit.",
        'ask',
        capabilities
      );
      expect(system).toMatch(/Viewers watch [^.]*browser[^.]*leave their (own|notes) while the host allows guest notes/);
      expect(system).toMatch(
        /Copy editors (join from their own copy of SiteOrigin Studio|change words and pictures in their own copy of SiteOrigin Studio)/
      );
      expect(system).toMatch(/(They never change layout, what is on a page, styles|never layout or styles)/);
      expect(system).toMatch(/they have no AI at all: no AI chat, no questions and no edits|and have no AI at all\./);
      expect(system).not.toMatch(/Copy editors[^.]*(can|may) (use|ask)[^.]*AI/);
      expect(system).toMatch(
        /Collaborators (can )?also change [^.]*layout[^.]*styles[^.]*host's AI[^.]*only when the host turns on Allow AI editing for (that collaborator|them) in Share/
      );
      for (const hostOnly of [
        /Admitting guests|admitting and removing guests/,
        /AI access/,
        /exporting/,
        /publishing/,
        /[Vv]ersions/,
        /History/,
        /shared project's site settings/
      ])
        expect(system).toMatch(hostOnly);
    }
  );

  it('lists every part of what stays with the host, for a larger model', async () => {
    const system = await systemFor('What can guests not do in a live session?', 'ask', native);
    expect(system).toContain('Viewers and Copy editors never use AI in the session');
    expect(system).toContain(
      "which is off by default, can be limited to a number of requests, and runs on the host's computer and AI provider"
    );
    expect(system).toContain(
      "Host-only: admitting and removing guests and changing their roles, guests' AI access, exporting and publishing, Versions and History, the code, the project brief, the shared project's site settings, adding fonts, and capturing client review editions."
    );
    expect(system).toContain('and resolve or delete notes');
    expect(system).toContain("including an entry's body with its links and pictures, and new entries as drafts");
  });

  it.each([
    ['an edit', native],
    ["a constrained local model's edit", constrained]
  ] as const)('keeps %s free of it', async (_name, capabilities) => {
    const system = await systemFor('Add a heading', 'edit', capabilities);
    expect(system).not.toContain('Reviewing the site with others');
    expect(system).not.toContain('About reviewing with others');
    expect(system).not.toContain('SiteOrigin Studio imports no feedback file');
  });
});

describe('A question about leaving SiteOrigin Studio hears that a published website keeps working (#2788)', () => {
  const constrained = { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_768 };
  const native = { toolCalling: 'native' as const, contextWindowTokens: 200000 };
  const systemFor = async (mode: 'ask' | 'edit', capabilities: Partial<ModelCapabilities>) => {
    const session = await sessionFor();
    const { adapter, run } = runner(session, [() => finish('Here is how it works.')]);
    const base = adapter.capabilities.bind(adapter);
    adapter.capabilities = () => ({ ...base(), ...capabilities });
    await run(mode === 'ask' ? 'What happens to my website if I stop using SiteOrigin Studio?' : 'Add a heading', { mode });
    return adapter.requests[0].system.replace(/\s+/g, ' ');
  };

  it.each([
    ['a question', native],
    ['a question to a constrained local model', constrained]
  ] as const)('tells %s so', async (_name, capabilities) => {
    const system = await systemFor('ask', capabilities);
    expect(system).toContain('published website keeps working if they stop using or uninstall SiteOrigin Studio');
    expect(system).toContain('visual editing needs SiteOrigin Studio');
  });

  it.each([
    ['an edit', native],
    ["a constrained local model's edit", constrained]
  ] as const)('keeps %s free of it', async (_name, capabilities) => {
    expect(await systemFor('edit', capabilities)).not.toContain('stop using or uninstall SiteOrigin Studio');
  });
});

describe('A question about the AI or exports hears where the request goes and what each export holds (#2910)', () => {
  const constrained = { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_768 };
  const native = { toolCalling: 'native' as const, contextWindowTokens: 200000 };
  type To = { provider: 'openai' | 'anthropic' | 'local'; localServer?: string };
  const QUESTION = 'Explain what page information you receive and whether this configured endpoint is on this machine';
  /** A runner whose adapter factory reports wherever `where.to` says, at the time each request starts. */
  const routed = async (where: { to: To }, turns: number, capabilities: Partial<ModelCapabilities>) => {
    const session = await sessionFor();
    let fake: FakeAdapter | undefined;
    const r = runner(
      session,
      Array.from({ length: turns }, () => () => finish('Here is how it works.')),
      {
        adapter: async () => ({
          adapter: fake!,
          model: 'same-model',
          provider: where.to.provider,
          ...(where.to.localServer ? { localServer: where.to.localServer } : {})
        })
      }
    );
    fake = r.adapter;
    const base = r.adapter.capabilities.bind(r.adapter);
    r.adapter.capabilities = () => ({ ...base(), ...capabilities });
    return r;
  };
  const systemFor = async (to: To, mode: 'ask' | 'edit', capabilities: Partial<ModelCapabilities>) => {
    const { adapter, run } = await routed({ to }, 1, capabilities);
    await run(mode === 'ask' ? QUESTION : 'Add a heading', { mode });
    return adapter.requests[0].system.replace(/\s+/g, ' ');
  };

  const FULL = /Exports, drafts and private notes \(answer from this\)/;
  const SHORT = /Exports \(Publish your website, Export files\) put nothing on a host/;
  const exportFacts = (system: string, short: boolean) => {
    expect(system).toMatch(short ? SHORT : FULL);
    expect(system).not.toMatch(short ? FULL : SHORT);
    expect(system).toMatch(
      /Website files, ready to upload(?: \(Node\.js server[^)]*\))? is the public website: (it leaves out draft pages and draft entries|no drafts)/
    );
    expect(system).toMatch(
      /(the library files only drafts use, and the author's private project brief and to-do list|no library files only drafts use, no brief or to-do list)/
    );
    expect(system).toMatch(/put(s)? nothing on a host/);
    expect(system).toMatch(/Editable project (is the project itself[^.]*: by default it )?keeps (the )?drafts/);
    // Held out of the copy's build, not merely moved.
    expect(system).toMatch(
      /`siteorigin\/draft-assets\/`(,| so a build of the copy as exported) left out of its build|`siteorigin\/draft-assets\/` so a build of the copy as exported leaves them out/
    );
    expect(system).toMatch(/Published content only[^.]*leaves out (the )?drafts, unused library files/);
    // The notes checkbox governs the brief with Published content only on or off.
    expect(system).toMatch(/Include the project brief \(or (the )?to-do list[^)]*\)[^.]*with Published content only on or off/);
    expect(system).toMatch(/keep (the drafts as drafts|them as drafts) and export Website files/);
    expect(system).not.toMatch(/delete (your |the )?(unpublished|draft) (posts|pages) to keep/i);
    expect(system).not.toMatch(/the live version of your site/i);
  };

  it.each([
    [
      'a hosted OpenAI question',
      { provider: 'openai' } as To,
      native,
      /SiteOrigin Studio sends this request to OpenAI, a hosted AI provider, over the internet[^:]*: the model does not run on this computer/
    ],
    [
      'a hosted Anthropic question',
      { provider: 'anthropic' } as To,
      native,
      /SiteOrigin Studio sends this request to Anthropic, a hosted AI provider, over the internet[^:]*: the model does not run on this computer/
    ],
    [
      'a loopback local question',
      { provider: 'local', localServer: 'http://127.0.0.1:8080/v1' } as To,
      native,
      /compatible server at the loopback address 127\.0\.0\.1:8080, on the computer running SiteOrigin Studio/
    ],
    [
      'a constrained loopback local question',
      { provider: 'local', localServer: 'http://localhost:11434/v1' } as To,
      constrained,
      /compatible server at the loopback address localhost:11434, on the computer running SiteOrigin Studio/
    ],
    [
      'a remote compatible server question',
      { provider: 'local', localServer: 'http://10.0.0.5:8080/v1' } as To,
      native,
      /compatible server at 10\.0\.0\.5:8080[^:]*: not a loopback address, so usually another machine, reached over the network/
    ],
    [
      'a constrained remote server question',
      { provider: 'local', localServer: 'http://10.0.0.5:8080/v1' } as To,
      constrained,
      /compatible server at 10\.0\.0\.5:8080[^:]*: not a loopback address, so usually another machine, reached over the network/
    ],
    [
      'a local question whose server is unknown',
      { provider: 'local' } as To,
      native,
      /compatible server chosen in Settings > AI assistant, and its address is not known here/
    ]
  ] as const)('tells %s where the request goes, what it carries and what each export holds', async (_name, to, capabilities, where) => {
    const system = await systemFor(to, 'ask', capabilities);
    expect(system).toMatch(where);
    // Only the one destination: a hosted or remote run never hears it is on this computer, a loopback one never that it is not.
    expect(system.match(/SiteOrigin Studio sends this request to/g)).toHaveLength(1);
    if (to.provider !== 'local' || to.localServer?.includes('10.0.0.5'))
      expect(system).not.toMatch(/on the computer running SiteOrigin Studio/);
    if (to.provider === 'local') {
      expect(system).not.toMatch(/a hosted AI provider/);
      // A server's address says where SiteOrigin Studio sends the request, never where the model runs.
      if (to.localServer) expect(system).toMatch(/Where the model runs depends on that server, which may pass the request on/);
    }
    expect(system).toMatch(/earlier reply in the conversation may describe an earlier request sent elsewhere/);
    expect(system).toMatch(/without (running )?checks/);
    expect(system).toMatch(/attached text files' text|Text files attached in chat \(Markdown, plain text, CSV, TSV or JSON\) go as text/);
    expect(system).toMatch(
      /pictures (only as text by ID, never the file|and other library files go only as text about them[^;]*; never the file or its pixels)/i
    );
    expect(system).toMatch(/not (an audit of )?every connection/i);
    exportFacts(system, capabilities === constrained);
  });

  it('names the new destination, not the old one, when the server changes within a conversation', async () => {
    const where: { to: To } = { to: { provider: 'local', localServer: 'http://127.0.0.1:8080/v1' } };
    const { adapter, run } = await routed(where, 2, native);
    await run(QUESTION, { mode: 'ask' });
    where.to = { provider: 'local', localServer: 'http://10.0.0.5:8080/v1' };
    await run('Does this request still stay on this machine?', { mode: 'ask' });
    const [first, second] = adapter.requests;
    expect(first.system).toContain('loopback address 127.0.0.1:8080');
    // The part kept for the provider's cache is rebuilt for the new server.
    const stable = second.system.slice(0, second.stableSystem);
    expect(stable).toContain('compatible server at 10.0.0.5:8080');
    expect(second.system).not.toContain('127.0.0.1:8080');
    // The earlier answer is replayed, so the model is told which destination is current.
    expect(second.items.some((i) => JSON.stringify(i).includes('Here is how it works.'))).toBe(true);
    expect(stable).toContain('This is where the current request goes');
  });

  it('tells a live-session guest’s question that it went through the host, never where the host’s AI runs', () => {
    for (const to of [
      { provider: 'openai' as const },
      { provider: 'local' as const, localServer: 'http://127.0.0.1:8080/v1' },
      { provider: 'local' as const, localServer: 'http://10.0.0.5:8080/v1' }
    ]) {
      const text = askDestination(to, true);
      expect(text).toMatch(
        /^This question came from a guest in a live session: their message and editor context went through the live session to the host's SiteOrigin Studio/
      );
      expect(text).toContain("the host's AI, as the host chose in their Settings > AI assistant");
      expect(text).toContain('never guess or name it');
      expect(text).toContain("The host's project brief and to-do list are not sent with a guest's question");
      // A guest is never told where the host's AI runs (shared/live/ai.ts).
      expect(text).not.toMatch(/OpenAI|127\.0\.0\.1|10\.0\.0\.5|loopback|hosted AI provider/);
    }
    expect(askDestination({ provider: 'openai' })).not.toMatch(/guest|host's/);
  });

  it('says an unreadable server address is unknown rather than guessing', () => {
    expect(askDestination({ provider: 'local', localServer: 'not a url' })).toContain('its address is not known here');
    expect(askDestination({ provider: 'local', localServer: 'http://[::1]:8080/v1' })).toContain('loopback address [::1]:8080');
  });

  it.each([
    ['an edit', { provider: 'local', localServer: 'http://127.0.0.1:8080/v1' } as To, native],
    ["a constrained local model's edit", { provider: 'local', localServer: 'http://127.0.0.1:8080/v1' } as To, constrained],
    ['a hosted edit', { provider: 'openai' } as To, native]
  ] as const)('keeps %s free of it', async (_name, to, capabilities) => {
    const system = await systemFor(to, 'edit', capabilities);
    expect(system).not.toContain('SiteOrigin Studio sends this request to');
    expect(system).not.toMatch(/The AI model and what it receives|Answer questions about the AI from here/);
    expect(system).not.toMatch(FULL);
    expect(system).not.toMatch(SHORT);
  });
});

describe('A question about syncing and custom code is grounded in what an exported project does (#2832)', () => {
  const constrained = { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_768 };
  const native = { toolCalling: 'native' as const, contextWindowTokens: 200000 };
  const source = {
    schemaVersion: 1,
    id: 'cms',
    name: 'CMS',
    adapter: 'rest',
    collectionId: 'posts',
    config: { url: 'https://example.com/posts' }
  };
  const systemFor = async (text: string, capabilities: Partial<ModelCapabilities>, withSource: boolean) => {
    const session = await sessionFor(withSource ? (state) => void (state.sources = { cms: source }) : undefined);
    const { adapter, run } = runner(session, [() => finish('Here is how it works.')]);
    const base = adapter.capabilities.bind(adapter);
    adapter.capabilities = () => ({ ...base(), ...capabilities });
    await run(text, { mode: 'ask' });
    return adapter.requests[0].system.replace(/\s+/g, ' ');
  };

  it.each([
    ['a question', native],
    ['a question to a constrained local model', constrained]
  ] as const)(
    'tells %s on a project with a source that npm run sync regenerates the pages without SiteOrigin Studio',
    async (_name, capabilities) => {
      const system = await systemFor(
        'Explain the current path from external data changes to rebuilt pages and export. Can sync alone regenerate all pages in this version?',
        capabilities,
        true
      );
      expect(system).toMatch(/Sync now on the (synced )?collection in Content/);
      expect(system).toMatch(/Publish to web/);
      expect(system).toMatch(/Export files/);
      expect(system).toContain('Editable project');
      expect(system).toContain('Published content only off');
      expect(system).toContain('`npm run sync`');
      expect(system).toContain('scripts/sync-sources.mjs');
      expect(system).toContain('`npm run sync && npm run build`');
      for (const file of [/index and archive pages|pages, archives/, /sitemap/, /rss/i, /llms\.txt/, /Markdown copies/])
        expect(system).toMatch(file);
      expect(system).toContain('(`${secret:contentful-token}` is `CONTENTFUL_TOKEN`)');
      expect(system).toMatch(/full size until (the project is next opened in SiteOrigin Studio|SiteOrigin Studio next opens the project)/);
      // A project with a source still hears where code goes, and a small model hears only the short copy.
      expect(system).toContain('`src/lib/siteorigin/custom/`');
      if (capabilities === constrained) expect(system).not.toContain('Never say that a sync only refreshes');
    }
  );

  it('tells a larger model that a sync writes every file or none and never to say it only refreshes data', async () => {
    const system = await systemFor(
      'Summarize which steps were autonomous commands and what would block a fully unattended CMS pipeline.',
      native,
      true
    );
    expect(system).toContain('stops with nothing written when a generated one was changed by hand');
    expect(system).toContain('run an interrupted one again to finish it');
    expect(system).toContain('Never say that a sync only refreshes the data or that pages can be regenerated only in SiteOrigin Studio.');
  });

  it.each([
    ['a question', native],
    ['a question to a constrained local model', constrained]
  ] as const)('leaves npm run sync out of %s on a project with no source', async (_name, capabilities) => {
    const system = await systemFor('How do I publish my site?', capabilities, false);
    for (const text of ['npm run sync', 'sync-sources.mjs', 'CONTENTFUL_TOKEN', 'Sync now']) expect(system).not.toContain(text);
  });

  it.each([
    ['a question', native],
    ['a question to a constrained local model', constrained]
  ] as const)('tells %s which files are generated and where custom code goes, not Component Studio', async (_name, capabilities) => {
    const system = await systemFor(
      'Explain which files or components are generated and which supported locations are intended for my custom code.',
      capabilities,
      false
    );
    expect(system).toMatch(/`src\/routes\/` and `src\/lib\/siteorigin\/`[^.]*generated/);
    expect(system).toMatch(/generated comment|start with a comment/);
    expect(system).toMatch(/`src\/lib\/siteorigin\/custom\/`,? \(?(made with )?New code component in (the )?Components( panel)?/);
    expect(system).toMatch(
      /`src\/routes\/api\/`[^;]*API endpoints in Site settings|`src\/routes\/api\/`, made in Site settings under API endpoints/
    );
    expect(system).toMatch(/`src\/hooks\.server\.ts`[^;]*`(handle = )?sequence\(siteoriginHandle, \w+\)`/);
    expect(system).toMatch(/delet(e|ing) the generated `src\/hooks\.server\.js`/);
    expect(system).toMatch(/Edit code/);
    expect(system).toMatch(/Custom code in Site settings for head code and CSS|head code and CSS in Site settings under Custom code/);
    expect(system).toMatch(/published with a server|on a site with a server/);
    expect(system).toMatch(/Developer mode/);
    expect(system).toMatch(
      /(visually only through (the )?(declared )?properties|only through the properties it declares) and (the )?style controls/
    );
    expect(system).toMatch(/Component Studio[^.]*is not where code files go/);
    expect(system).not.toMatch(/(code|Svelte) (goes|belongs) in Component Studio/);
  });
});

describe('Chat undoes and redoes (#1405)', () => {
  it('"Undo my last change" steps History once, reports it, and steps it no more', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const { adapter, run } = runner(session, [
      () => [call('c1', 'step_history', { direction: 'undo' })],
      // The model tries to step again: one History step per request.
      () => [call('c3', 'step_history', { direction: 'undo' })],
      () => finish('I undid "Rename Home to Welcome".')
    ]);
    const result = await run('Undo my last change');
    expect(adapter.requests[0].tools.map((t) => t.name)).toContain('step_history');
    expect(resultOf(adapter, 'c1')).toMatchObject({ ok: true, direction: 'undo', label: 'Rename Home to Welcome' });
    expect(resultOf(adapter, 'c3')).toMatchObject({ ok: false, error: { code: 'CONFLICT', recoverable: false } });
    expect(resultOf(adapter, 'c3').error.message).toMatch(/already undid "Rename Home to Welcome"/);
    // The model is told what Undo would take back before it calls it, as data (a guest's edit may have named it), never
    // in the tool's instructions.
    const context = JSON.parse(
      /<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec((adapter.requests[0].items.at(-1) as { text: string }).text)![1]
    );
    expect(context.history).toEqual({ undoTakesBack: 'Rename Home to Welcome', redoPutsBack: null });
    expect(JSON.stringify(adapter.requests[0].tools)).not.toContain('Rename Home to Welcome');
    expect(homeTitle(session)).toBe('Home');
    expect(result?.status).toBe('completed');
    expect(result?.changes).toEqual([{ label: 'Undid "Rename Home to Welcome"', historyStep: 'undo' }]);
    // The step is the author's in History, redone from the toolbar, never this turn's to undo.
    expect(result?.canUndo).toBe(false);
    expect(session.activeRun).toBeNull();
    expect(existsSync(session.local('sessions', 'active-run.json'))).toBe(false);
    expect(session.historyInfo().canRedo).toBe(true);
    // The system prompt says to use the tool, not to point at a shortcut.
    expect(adapter.requests[0].system).toContain('call step_history');
    expect(adapter.requests[0].system).toContain('when they name a different change, do not call it');
  });

  it('sends back a change sent beside the step in the same response, to make in the next step against what the step left (#2012)', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const both: ModelEvent = {
      type: 'done',
      stopReason: 'tool_use',
      text: '',
      toolCalls: [
        { id: 'c1', name: 'step_history', arguments: JSON.stringify({ direction: 'undo' }) },
        {
          id: 'c2',
          name: 'apply_operations',
          arguments: JSON.stringify({
            expectedRevision: session.revision + 1,
            operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start here' }]
          })
        }
      ]
    };
    const { adapter, run } = runner(session, [
      () => [both],
      () => [
        call('c3', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start here' }]
        })
      ],
      () => finish('Undid the rename and renamed Home to Start here.')
    ]);
    const result = await run('Undo that, then rename Home to Start here');
    expect(resultOf(adapter, 'c2')).toMatchObject({ ok: false, error: { code: 'STALE_REVISION', recoverable: true } });
    expect(resultOf(adapter, 'c2').error.message).toMatch(/step_history undid "Rename Home to Welcome" earlier in this response/);
    expect(resultOf(adapter, 'c3').ok, JSON.stringify(resultOf(adapter, 'c3'))).toBe(true);
    expect(homeTitle(session)).toBe('Start here');
    expect(result?.status).toBe('completed');
    expect(result?.changes[0]).toEqual({ label: 'Undid "Rename Home to Welcome"', historyStep: 'undo' });
    expect(result?.changes.length).toBeGreaterThan(1);
    expect(result?.canUndo).toBe(true);
  });

  it('is partly done when the change asked for after the step is refused and never made (#2012)', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const { adapter, run } = runner(session, [
      () => [call('c1', 'step_history', { direction: 'undo' })],
      () => [
        call('c2', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.update', pageId: 'page_gone', title: 'Start here' }]
        })
      ],
      () => finish('I undid the rename and renamed the page.')
    ]);
    const result = await run('Undo that last change, and then rename the Services page to Start here');
    expect(resultOf(adapter, 'c2').ok).toBe(false);
    expect(homeTitle(session)).toBe('Home');
    expect(result?.status).toBe('partial');
    expect(result?.changes).toEqual([{ label: 'Undid "Rename Home to Welcome"', historyStep: 'undo' }]);
    expect(result?.checks?.map((c) => c.text)).toContain(
      'A change this request tried after that step was not made. Ask for it again in a new message.'
    );
    // Nothing of the run's own was kept, so there is nothing to undo or continue, and the step stays the author's.
    expect(result?.canUndo).toBe(false);
    expect(result?.incomplete).toBeUndefined();
    expect(session.activeRun).toBeNull();
    expect(session.historyInfo().canRedo).toBe(true);
  });

  it('rolls back only the change made after the step when the request is stopped, keeping the step and its Redo (#2012)', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const entries = session.historyInfo().entries.length;
    const ref: { orch?: Orchestrator } = {};
    const { adapter, run, orch } = runner(session, [
      () => [call('c1', 'step_history', { direction: 'undo' })],
      () => [
        call('c2', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start here' }]
        })
      ],
      () => {
        // The change landed; the author stops the request before it finishes.
        expect(homeTitle(session)).toBe('Start here');
        ref.orch!.stop();
        return finish('Done.');
      }
    ]);
    ref.orch = orch;
    const result = await run('Undo that last change, and then rename Home to Start here');
    expect(resultOf(adapter, 'c2').ok).toBe(true);
    expect(homeTitle(session)).toBe('Home');
    expect(result?.status).toBe('partial');
    expect(result?.summary).toMatch(/^Undid "Rename Home to Welcome"\..*The changes made after it were undone\.$/);
    expect(result?.changes).toEqual([{ label: 'Undid "Rename Home to Welcome"', historyStep: 'undo' }]);
    expect(result?.canUndo).toBe(false);
    const h = session.historyInfo();
    expect(h.entries.length).toBe(entries);
    expect(h.canRedo).toBe(true);
    expect(session.activeRun).toBeNull();
    expect(existsSync(session.local('sessions', 'active-run.json'))).toBe(false);
    expect((await session.redo()).ok).toBe(true);
    expect(homeTitle(session)).toBe('Welcome');
  });

  it('names a page the page tool could not build after the step', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const { adapter, run } = runner(session, [
      () => [call('c1', 'step_history', { direction: 'undo' })],
      () => [
        call('c2', 'upsert_page_with_sections', {
          slug: 'workshops',
          title: 'Workshops',
          sections: [{ componentId: 'no.such-component', props: { heading: 'Make with us' } }]
        })
      ],
      () => finish('Undid the rename.')
    ]);
    const result = await run('Undo that, then build a Workshops page');
    expect(resultOf(adapter, 'c2').ok).toBe(false);
    // The page asked for after the step was not made: the request is partly done (#2012).
    expect(result?.status).toBe('partial');
    expect(result?.checks?.map((c) => c.text).join(' ')).toMatch(/workshops/i);
    expect(Object.values(session.state.pages).some((p) => p.title === 'Workshops')).toBe(false);
  });

  it('undoes, then makes the follow-up change against the project as the step left it, in the same request (#2012)', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const entries = session.historyInfo().entries.length;
    const { adapter, run, orch, events } = runner(session, [
      () => [call('c1', 'step_history', { direction: 'undo' })],
      () => [
        call('c2', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start here' }]
        })
      ],
      () => finish('I undid "Rename Home to Welcome" and renamed Home to Start here.')
    ]);
    const result = await run('Undo that last change, and then rename Home to Start here');
    expect(resultOf(adapter, 'c1')).toMatchObject({ ok: true, direction: 'undo', label: 'Rename Home to Welcome' });
    expect(resultOf(adapter, 'c2').ok, JSON.stringify(resultOf(adapter, 'c2'))).toBe(true);
    expect(homeTitle(session)).toBe('Start here');
    expect(result?.status).toBe('completed');
    expect(result?.changes.map((c) => c.label)).toContain('Undid "Rename Home to Welcome"');
    expect(result?.changes.length).toBeGreaterThan(1);
    // The follow-up is this turn's one History entry, recorded after the step: an edit after Undo, so the undone
    // rename is no longer there to redo.
    const h = session.historyInfo();
    expect(h.entries.length).toBe(entries);
    expect(h.canRedo).toBe(false);
    expect(session.activeRun).toBeNull();
    expect(existsSync(session.local('sessions', 'active-run.json'))).toBe(false);
    // Undo on the turn takes back the follow-up only, leaving the step as it stands.
    expect(result?.canUndo).toBe(true);
    const runId = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message?.runId;
    expect((await orch.undoTurn(runId!)).ok).toBe(true);
    expect(homeTitle(session)).toBe('Home');
  });

  it('never keeps the change made after the step once the request is stopped as it is kept, so the step can still be redone (#2012)', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const ref: { orch?: Orchestrator } = {};
    const { run, orch } = runner(session, [
      () => [call('c1', 'step_history', { direction: 'undo' })],
      () => [
        call('c2', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start here' }]
        })
      ],
      () => finish('Undid the rename and renamed Home to Start here.')
    ]);
    ref.orch = orch;
    // The author stops the request as its checked changes are about to be kept.
    const complete = session.completeRun.bind(session);
    session.completeRun = (...args: Parameters<ProjectSession['completeRun']>) => {
      ref.orch!.stop();
      return complete(...args);
    };
    const result = await run('Undo that last change, and then rename Home to Start here');
    expect(homeTitle(session)).toBe('Home');
    expect(result?.status).toBe('partial');
    expect(result?.canUndo).toBe(false);
    expect(session.activeRun).toBeNull();
    expect(session.historyInfo().canRedo).toBe(true);
  });

  it('never says the change made after the step was undone when its rollback could not be confirmed (#2012)', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const ref: { orch?: Orchestrator } = {};
    const { run, orch } = runner(session, [
      () => [call('c1', 'step_history', { direction: 'undo' })],
      () => [
        call('c2', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start here' }]
        })
      ],
      () => {
        ref.orch!.stop();
        return finish('Done.');
      }
    ]);
    ref.orch = orch;
    // As when another app took the project over: the rollback is reopening's to settle.
    const abort = session.abortRun.bind(session);
    session.abortRun = async () => ({ restored: false });
    const result = await run('Undo that last change, and then rename Home to Start here');
    expect(result?.status).toBe('failed');
    expect(result?.summary).toMatch(/could not be confirmed undone/);
    expect(result?.summary).not.toMatch(/were undone\./);
    expect(result?.changes).toEqual([{ label: 'Undid "Rename Home to Welcome"', historyStep: 'undo' }]);
    session.abortRun = abort;
    await session.abortRun();
  });

  it('never says the change made after the step was undone when keeping it failed part way (#2012)', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const { run } = runner(session, [
      () => [call('c1', 'step_history', { direction: 'undo' })],
      () => [
        call('c2', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start here' }]
        })
      ],
      () => finish('Undid the rename and renamed Home to Start here.')
    ]);
    // As when the journal that keeps the run could not be written: the session lets go of the run, and reopening decides.
    session.completeRun = async () => {
      session.activeRun = null;
      throw new Error('The disk is full.');
    };
    const result = await run('Undo that last change, and then rename Home to Start here');
    expect(result?.status).toBe('failed');
    expect(result?.summary).toMatch(/could not be confirmed undone/);
    expect(result?.changes).toEqual([{ label: 'Undid "Rename Home to Welcome"', historyStep: 'undo' }]);
  });

  it('offers Developer mode when what was asked after the step needs it (#2049, #2012)', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const { run } = runner(session, [
      () => [call('c1', 'step_history', { direction: 'undo' })],
      () => finish('I undid the rename. A working calculator needs Developer mode, which is off, so it was not added.')
    ]);
    const result = await run('Undo that last change, and then add a working solar calculator');
    expect(result?.status).toBe('partial');
    expect(result?.needs).toBe('developer-mode');
    expect(result?.changes).toEqual([{ label: 'Undid "Rename Home to Welcome"', historyStep: 'undo' }]);
    expect(result?.canUndo).toBe(false);
  });

  it('keeps the change made after the step when the model tries to step History again, however often (#2012)', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const { adapter, run } = runner(session, [
      () => [call('c1', 'step_history', { direction: 'undo' })],
      () => [
        call('c2', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start here' }]
        })
      ],
      () => [call('c3', 'step_history', { direction: 'undo' })],
      () => [call('c4', 'step_history', { direction: 'undo' })],
      () => finish('Undid the rename and renamed Home to Start here.')
    ]);
    const result = await run('Undo that last change, and then rename Home to Start here');
    expect(resultOf(adapter, 'c4')).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(homeTitle(session)).toBe('Start here');
    expect(result?.status).toBe('completed');
    expect(result?.canUndo).toBe(true);
  });

  it('counts what the step brought back as the project as it was, never as a problem the change after it made (#2012)', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const about = Object.values(session.state.pages).find((p) => p.title === 'About')!;
    // The rename fixed a build error; undoing it brings the error back.
    const broken = {
      severity: 'error' as const,
      code: 'COMPILE_FAILED',
      message: 'Home does not build.',
      owner: { kind: 'page', id: session.state.site.homePageId },
      site: 'home'
    };
    const { adapter, run } = runner(
      session,
      [
        () => [call('c1', 'step_history', { direction: 'undo' })],
        () => [
          call('c2', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [{ type: 'page.update', pageId: about.id, title: 'Our story' }]
          })
        ],
        () => finish('Undid the rename and renamed About to Our story.')
      ],
      { compileAll: async () => (homeTitle(session) === 'Home' ? [broken] : []) }
    );
    const result = await run('Undo that last change, and then rename About to Our story');
    expect(resultOf(adapter, 'c2').ok).toBe(true);
    // No repair is asked for: the error is the author's, from before the change.
    expect(adapter.requests.some((r) => r.items.some((i) => i.kind === 'user' && i.text.startsWith('Validation found new errors')))).toBe(
      false
    );
    expect(result?.status).toBe('completed');
    expect(session.state.pages[about.id].title).toBe('Our story');
  });

  it('redoes in a later request', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    await session.undo();
    const { adapter, run } = runner(session, [() => [call('c1', 'step_history', { direction: 'redo' })], () => finish('Redone.')]);
    const result = await run('Redo that');
    expect(resultOf(adapter, 'c1')).toMatchObject({ ok: true, direction: 'redo', label: 'Rename Home to Welcome' });
    expect(homeTitle(session)).toBe('Welcome');
    expect(result?.changes.map((c) => c.label)).toEqual(['Redid "Rename Home to Welcome"']);
  });

  it('is not offered to a question, nor to a guest in a live session', async () => {
    const session = await sessionFor();
    await rename(session, 'Welcome');
    const ask = runner(session, [() => finish('Use Undo.')]);
    await ask.run('Undo my last change', { mode: 'ask' });
    expect(ask.adapter.requests[0].tools.map((t) => t.name)).not.toContain('step_history');
    const guest = runner(session, [() => finish('Done.')]);
    await guest.run(
      'Undo my last change',
      { mode: 'edit', scope: 'page' },
      { guestName: 'Ann', grantId: 'grant-1', accept: () => null, check: () => null }
    );
    const names = guest.adapter.requests[0].tools.map((t) => t.name);
    expect(names).not.toContain('step_history');
    expect(names).not.toContain('set_preview');
    // Nor to a "continue", which carries on a request that may have stepped History already (#2012).
    const more = runner(session, [() => finish('Done.')]);
    await more.run('continue');
    expect(more.adapter.requests[0].tools.map((t) => t.name)).not.toContain('step_history');
    expect(homeTitle(session)).toBe('Welcome');
  });
});

describe('Chat switches the preview controls (#1405)', () => {
  it('in a question, without a revision or a History step', async () => {
    const session = await sessionFor();
    const revision = session.revision;
    const entries = session.historyInfo().entries.length;
    const { adapter, run, editor } = runner(session, [
      () => [call('c1', 'set_preview', { viewport: 'phone', scheme: 'dark' })],
      () => finish('The preview is at phone width in dark colors.')
    ]);
    const result = await run('Switch to phone view and turn on dark mode preview', { mode: 'ask' });
    expect(adapter.requests[0].tools.map((t) => t.name)).toContain('set_preview');
    expect(editor.asked).toEqual([{ viewport: 'phone', scheme: 'dark' }]);
    expect(resultOf(adapter, 'c1')).toMatchObject({ ok: true, now: { width: 390, preset: 'phone', scheme: 'dark' } });
    expect(session.revision).toBe(revision);
    expect(session.historyInfo().entries.length).toBe(entries);
    expect(result?.status).toBe('no-changes');
    expect(adapter.requests[0].system).toContain('call set_preview');
  });

  it('never for a question about how to do something, after a greeting too (#5776)', async () => {
    const session = await sessionFor();
    const { adapter, run, editor } = runner(session, [
      () => [call('c1', 'set_preview', { viewport: 'phone' })],
      () => finish('Choose Phone in the toolbar.')
    ]);
    await run('Hey, how do I switch the preview to phone width?', { mode: 'ask' });
    expect(adapter.requests[0].tools.map((t) => t.name)).not.toContain('set_preview');
    expect(resultOf(adapter, 'c1')).toMatchObject({ ok: false });
    expect(editor.asked).toEqual([]);
  });

  it('to Wide desktop by name (#4730)', async () => {
    const session = await sessionFor();
    const { adapter, run, editor } = runner(session, [
      () => [call('c1', 'set_preview', { viewport: 'wide' })],
      () => finish('The preview is at Wide desktop, 1920px.')
    ]);
    await run('Show me the page on a wide desktop', { mode: 'ask' });
    expect(editor.asked).toEqual([{ viewport: 'wide' }]);
    expect(resultOf(adapter, 'c1')).toMatchObject({ ok: true, now: { width: 1920, preset: 'wide' } });
    // The model is told each preset's own width (#4844).
    const offered = adapter.requests[0].tools.find((t) => t.name === 'set_preview');
    expect(JSON.stringify(offered)).toContain('A width preset: wide 1920px, desktop 1280px, tablet 834px, phone 390px.');
  });

  it('in an edit request, which keeps the project unchanged and nothing to undo', async () => {
    const session = await sessionFor();
    const revision = session.revision;
    const { adapter, run, editor } = runner(session, [
      () => [call('c1', 'set_preview', { mode: 'preview', width: 600 })],
      () => finish('Previewing.')
    ]);
    const result = await run('Preview it at 600px');
    expect(resultOf(adapter, 'c1').ok).toBe(true);
    expect(editor.asked).toEqual([{ width: 600, mode: 'preview' }]);
    expect(session.revision).toBe(revision);
    expect(result?.canUndo).toBe(false);
  });

  it("switches Component Studio's sample, variant and UI state for the component the request is about (#1980)", async () => {
    const session = await sessionFor();
    const home = session.state.pages[session.state.site.homePageId];
    const fork = await session.apply(
      { operations: [{ type: 'component.fork', definitionId: (home.nodes[home.rootIds[0]] as InstanceNode).definitionId }] },
      { label: 'Edit everywhere', source: 'user' }
    );
    const id = (fork.results![0] as { definitionId: string }).definitionId;
    const revision = session.revision;
    const studio = { sample: 'long', variants: [{ axis: 'tone', option: 'muted' }], states: [{ name: 'open', value: true }] };
    // The starter's sections are code components, which a run reaches only with Developer mode.
    const { adapter, run, editor } = runner(session, [() => [call('c1', 'set_preview', { studio })], () => finish('Showing long copy.')], {
      codeEnabled: async () => true
    });
    await run('Show it with long copy, the muted tone and the drawer open', { component: { id, name: 'Hero' } });
    expect(resultOf(adapter, 'c1').ok).toBe(true);
    expect(adapter.requests[0].system).toContain('Component Studio is open');
    // Bound to the component the request is about, so another studio opened since is never changed.
    expect(editor.asked).toEqual([{ studio: { definitionId: id, ...studio } }]);
    expect(session.revision).toBe(revision);
  });

  it('says the editor refused, rather than claiming a change', async () => {
    const session = await sessionFor();
    const controlPreview = async (): Promise<PreviewControlResult> => ({
      now: { width: 1280, preset: 'desktop', scheme: 'system', mode: 'edit', darkPalette: false },
      changed: [],
      refused: [{ setting: 'scheme', reason: 'This site has a single color palette.' }]
    });
    const { adapter, run } = runner(
      session,
      [() => [call('c1', 'set_preview', { scheme: 'dark' })], () => finish('This site has no dark colors.')],
      { controlPreview }
    );
    await run('Dark mode please', { mode: 'ask' });
    expect(resultOf(adapter, 'c1')).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: 'This site has a single color palette.' }
    });
  });

  it('opens a page nested under others in a question, by its title, without a revision or a History step (#2747)', async () => {
    const session = await sessionFor();
    await session.apply({ operations: [{ type: 'page.create', title: 'Team', route: '/team/' }] }, { label: 'Add Team', source: 'user' });
    await session.apply(
      { operations: [{ type: 'page.create', title: 'Sofia Rossi', route: '/team/sofia/' }] },
      { label: 'Add Sofia', source: 'user' }
    );
    const sofia = Object.values(session.state.pages).find((p) => p.route === '/team/sofia/')!;
    const revision = session.revision;
    const entries = session.historyInfo().entries.length;
    const { adapter, run, editor } = runner(session, [
      () => [call('c1', 'set_preview', { page: 'Sofia Rossi' })],
      () => finish('Sofia Rossi is open.')
    ]);
    const result = await run('Open Sofia’s profile; do not edit.', { mode: 'ask' });
    expect(adapter.requests[0].tools.map((t) => t.name)).toContain('set_preview');
    expect(adapter.requests[0].system).toContain('go to a page');
    expect(editor.asked).toEqual([{ pageId: sofia.id }]);
    expect(resultOf(adapter, 'c1')).toMatchObject({ ok: true, changed: ['page'], now: { page: { id: sofia.id } } });
    expect(session.revision).toBe(revision);
    expect(session.historyInfo().entries.length).toBe(entries);
    expect(result?.status).toBe('no-changes');
  });

  it('is reached by a small model asked to open a page by part of its title, in a question or an edit request (#3863)', async () => {
    const session = await sessionFor();
    await session.apply({ operations: [{ type: 'page.create', title: 'Team', route: '/team/' }] }, { label: 'Add Team', source: 'user' });
    await session.apply(
      { operations: [{ type: 'page.create', title: 'Sofia Rossi', route: '/team/sofia/' }] },
      { label: 'Add Sofia', source: 'user' }
    );
    const sofia = Object.values(session.state.pages).find((p) => p.route === '/team/sofia/')!;
    for (const mode of ['ask', 'edit'] as const) {
      const revision = session.revision;
      const { adapter, run, editor } = runner(session, [
        () => [call('t1', 'request_tools', { groups: ['preview'] })],
        () => [call('c1', 'set_preview', { page: '/team/sofia/' })],
        () => finish('Sofia Rossi is open.')
      ]);
      (adapter as unknown as { capabilities: () => ModelCapabilities }).capabilities = () =>
        ({
          toolCalling: 'native',
          streaming: true,
          strictSchemas: false,
          parallelToolCalls: true,
          contextWindowTokens: 12_288,
          maxOutputTokens: 4000
        }) as ModelCapabilities;
      await run('Open Sofia’s profile; do not edit.', { mode });
      // The model asks for the preview itself, whatever words the request used: it comes on the next step.
      expect(
        adapter.requests[0].tools.map((t) => t.name),
        mode
      ).not.toContain('set_preview');
      expect(JSON.stringify(adapter.requests[0].tools.find((t) => t.name === 'request_tools')?.parameters), mode).toContain('"preview"');
      expect(
        adapter.requests[1].tools.map((t) => t.name),
        mode
      ).toContain('set_preview');
      expect(editor.asked).toEqual([{ pageId: sofia.id }]);
      expect(session.revision).toBe(revision);
    }
    // A small model asked for something else keeps its window for the rest.
    const other = runner(session, [() => finish('Done.')]);
    (other.adapter as unknown as { capabilities: () => ModelCapabilities }).capabilities = () =>
      ({
        toolCalling: 'native',
        streaming: true,
        strictSchemas: false,
        parallelToolCalls: true,
        contextWindowTokens: 12_288,
        maxOutputTokens: 4000
      }) as ModelCapabilities;
    await other.run('Change the heading on the Sofia Rossi page', { mode: 'ask' });
    expect(other.adapter.requests[0].tools.map((t) => t.name)).not.toContain('set_preview');
  });

  it('hears a page asked for by one word of its title or address, and nothing else', () => {
    const state = structuredClone(createStarterState('business', 'Studio', false));
    const home = state.pages[state.site.homePageId];
    state.pages.pg_sofia = { ...structuredClone(home), id: 'pg_sofia', title: 'Sofia Rossi', route: '/team/atelier/' };
    // A word of the title, the last part of the address alone, or the page's ID.
    for (const t of ['Open Sofia’s profile; do not edit.', 'Take me to the atelier', 'show me Rossi', 'Open pg_sofia'])
      expect(asksToShowPage(t, state), t).toBe(true);
    for (const t of [
      'Change the heading on the Sofia Rossi page',
      'Open our contacts list',
      'Make the Sofia link open in a new tab',
      'Open the menu'
    ])
      expect(asksToShowPage(t, state), t).toBe(false);
  });

  it('refuses a page the site does not have, or one beside studio, before the editor is asked anything', async () => {
    const session = await sessionFor();
    const { adapter, run, editor } = runner(session, [
      () => [call('c1', 'set_preview', { page: 'pg_nothere', viewport: 'phone' })],
      () => [call('c2', 'set_preview', { page: 'Home', studio: { sample: 'long' } })],
      () => [call('c3', 'set_preview', { page: 'Home', studio: { variants: [{ axis: 'tone', option: 'muted' }] } })],
      () => finish('There is no such page.')
    ]);
    await run('Open the Nowhere page at phone width', { mode: 'ask' });
    // Not even the width asked beside it reaches the editor.
    expect(resultOf(adapter, 'c1')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(resultOf(adapter, 'c1').error.message).toContain('No page has the ID, route or title "pg_nothere"');
    for (const id of ['c2', 'c3'])
      expect(resultOf(adapter, id), id).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('studio or page') }
      });
    expect(editor.asked).toEqual([]);
  });

  it('is offered only when the app can run it, after whatever task chose the rest', () => {
    const state = createStarterState('business', 'Studio', false);
    const base = {
      state,
      selection: null,
      capabilities: { toolCalling: 'native' as const, contextWindowTokens: 12_288 },
      codeEnabled: false,
      definitionOps: false
    };
    expect(toolsForRun(base).tools.map((t) => t.name)).not.toContain('set_preview');
    const mine = (r: ReturnType<typeof toolsForRun>) =>
      r.tools.map((t) => t.name).filter((n) => n === 'set_preview' || n === 'step_history');
    const both = { preview: true, history: true };
    // A larger model always has them; a question never steps History.
    const cloud = { ...base, capabilities: { toolCalling: 'native' as const, contextWindowTokens: 200_000 } };
    expect(mine(toolsForRun({ ...cloud, editor: both }))).toEqual(['set_preview', 'step_history']);
    expect(mine(toolsForRun({ ...cloud, ask: true, editor: both }))).toEqual(['set_preview']);
    // A small model's window is kept for the rest unless the request asks for them.
    expect(mine(toolsForRun({ ...base, editor: { ...both, asked: { preview: false, history: false } } }))).toEqual([]);
    expect(mine(toolsForRun({ ...base, editor: { ...both, asked: { preview: false, history: true } } }))).toEqual(['step_history']);
    expect(mine(toolsForRun({ ...base, ask: true, editor: { ...both, asked: { preview: true, history: true } } }))).toEqual([
      'set_preview'
    ]);
    expect(
      toolsForRun({ ...base, editor: { ...both, asked: { preview: true, history: true } } })
        .tools.map((t) => t.name)
        .slice(-2)
    ).toEqual(['set_preview', 'step_history']);
  });

  it('knows a request for the preview or for Undo when it sees one', () => {
    for (const t of [
      'Switch to phone view and turn on dark mode preview',
      'Show me this at 768px',
      'Go back to Edit mode',
      'What does it look like on mobile?'
    ])
      expect(asksForPreview(t), t).toBe(true);
    for (const t of ['Show me this on an iPhone', 'How does it look on desktop?']) expect(asksForPreview(t), t).toBe(true);
    // Component Studio's bar (#1980).
    for (const t of ['Switch the sample to long copy', 'Show it with empty fields', 'Preview the UI state with the drawer open'])
      expect(asksForPreview(t), t).toBe(true);
    for (const t of ['Undo my last change', 'Revert that', 'Put it back', 'redo', 'Go back one step'])
      expect(asksForHistory(t), t).toBe(true);
    for (const t of ['Add a pricing section', 'Rewrite the about page']) {
      expect(asksForPreview(t), t).toBe(false);
      expect(asksForHistory(t), t).toBe(false);
    }
  });

  it('knows which History step the author’s own words ask for, never a quoted, mentioned or refused one (#3863)', () => {
    for (const t of ['Undo my last change', 'Revert that', 'Go back one step', 'Take it back']) {
      expect(asksToStep(t, 'undo'), t).toBe(true);
      expect(asksToStep(t, 'redo'), t).toBe(false);
    }
    for (const t of ['redo', 'Put it back']) expect(asksToStep(t, 'redo'), t).toBe(true);
    for (const t of [
      "Don't undo anything",
      'Do not undo my last change, just make it blue',
      'Set the heading to "Undo"',
      "Set the heading to 'Undo'",
      'Name the button ‘Undo’',
      'Ask @[Undo button](node:abc) to be blue'
    ])
      expect(asksToStep(t, 'undo'), t).toBe(false);
  });
});

describe('A small model asks for the preview and History controls itself, in any language (#3863)', () => {
  // A small model's window, under FOCUSED_WINDOW_TOKENS, with room for the step that asks for the tool.
  const small = (adapter: FakeAdapter) => {
    (adapter as unknown as { capabilities: () => ModelCapabilities }).capabilities = () =>
      ({
        toolCalling: 'native',
        streaming: true,
        strictSchemas: false,
        parallelToolCalls: true,
        contextWindowTokens: 32_000,
        maxOutputTokens: 4000
      }) as ModelCapabilities;
  };
  const offered = (adapter: FakeAdapter, i: number) => adapter.requests[i].tools.map((t) => t.name);
  const menu = (adapter: FakeAdapter, i: number) =>
    (
      adapter.requests[i].tools.find((t) => t.name === 'request_tools')?.parameters.properties as
        { groups?: { items: { enum: string[] } } } | undefined
    )?.groups?.items.enum ?? [];
  const context = (adapter: FakeAdapter, i: number) =>
    JSON.parse(
      /<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(
        (adapter.requests[i].items.find((x) => x.kind === 'user') as { text: string }).text
      )![1]
    );

  it('shows a phone’s view asked for indirectly in English, as any other request: the model asks for it', async () => {
    const session = await sessionFor();
    const { adapter, run, editor } = runner(session, [
      () => [call('t1', 'request_tools', { groups: ['preview'] })],
      () => [call('c1', 'set_preview', { viewport: 'phone' })],
      () => finish('Here it is.')
    ]);
    small(adapter);
    await run('What would someone on the train see, holding it in one hand?', { mode: 'ask' });
    expect(offered(adapter, 0)).not.toContain('set_preview');
    expect(menu(adapter, 0)).toContain('preview');
    expect(offered(adapter, 1)).toContain('set_preview');
    expect(editor.asked).toEqual([{ viewport: 'phone' }]);
  });

  it('shows a phone’s view asked for indirectly, in French, in a question, without a revision', async () => {
    const session = await sessionFor();
    const revision = session.revision;
    const { adapter, run, editor } = runner(session, [
      () => [call('t1', 'request_tools', { groups: ['preview'] })],
      () => [call('c1', 'set_preview', { viewport: 'phone' })],
      () => finish('Voilà.')
    ]);
    small(adapter);
    const result = await run('Montre-moi ce que verrait quelqu’un dans le métro, son téléphone à la main.', { mode: 'ask' });
    expect(offered(adapter, 0)).not.toContain('set_preview');
    expect(menu(adapter, 0)).toContain('preview');
    // Only groups that would bring this question something: a site with no source gains nothing from one.
    expect(menu(adapter, 0)).not.toContain('data_sources');
    // A question changes nothing: Undo and Redo are never on its menu.
    expect(menu(adapter, 0)).not.toContain('undo_redo');
    expect(resultOf(adapter, 't1')).toMatchObject({ ok: true, opened: ['preview'], tools: ['set_preview'] });
    expect(offered(adapter, 1)).toContain('set_preview');
    expect(menu(adapter, 1)).not.toContain('preview');
    expect(editor.asked).toEqual([{ viewport: 'phone' }]);
    expect(session.revision).toBe(revision);
    expect(result?.status).toBe('no-changes');
  });

  /** Answer the run's question (the History step it names) with `answer`, and wait for the run to end. */
  const answering = async (
    session: ProjectSession,
    turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>,
    text: string,
    answer: string,
    extra: Partial<ConstructorParameters<typeof Orchestrator>[0]> = {}
  ) => {
    const r = runner(session, turns, extra);
    small(r.adapter);
    const home = session.state.pages[session.state.site.homePageId];
    const sent = await r.orch.send(text, { pageId: home.id, pageTitle: home.title, selection: null, selectionLabel: null, viewport: 1280 });
    expect(sent.ok).toBe(true);
    const asked = () => r.events.find((e) => e.message?.questions?.length)?.message?.questions?.[0];
    for (let i = 0; i < 300 && !asked() && r.orch.busy; i++) await new Promise((res) => setTimeout(res, 10));
    const question = asked();
    if (question) expect(r.orch.answer(sent.runId!, question.id!, answer)).toBe(true);
    while (r.orch.busy) await new Promise((res) => setTimeout(res, 5));
    return { ...r, question, result: [...r.events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message?.result };
  };

  it('undoes the change asked for in German once the author says yes to the step it names, told what Undo takes back once it has the tool', async () => {
    const session = await sessionFor();
    await rename(session, 'Willkommen');
    const turns = [
      () => [call('t1', 'request_tools', { groups: ['undo_redo'] })],
      () => [call('c1', 'step_history', { direction: 'undo' })],
      () => finish('Rückgängig gemacht.')
    ];
    const { adapter, question, result } = await answering(session, turns, 'Das war ein Fehler, nimm das bitte zurück.', 'Undo');
    // The model's own reading opened Undo, so the author confirms the step, by its History label.
    expect(question?.text).toBe('Undo “Rename Home to Willkommen”?');
    expect(question?.choices).toEqual(['Undo', 'Cancel']);
    expect(offered(adapter, 0)).not.toContain('step_history');
    expect(menu(adapter, 0)).toContain('undo_redo');
    // What Undo would take back is told only to a run that has it, from the step it has it.
    expect(context(adapter, 0).history).toBeUndefined();
    expect(offered(adapter, 1)).toContain('step_history');
    expect(context(adapter, 1).history).toEqual({ undoTakesBack: 'Rename Home to Willkommen', redoPutsBack: null });
    expect(resultOf(adapter, 'c1')).toMatchObject({ ok: true, direction: 'undo', label: 'Rename Home to Willkommen' });
    expect(homeTitle(session)).toBe('Home');
    expect(result?.changes).toEqual([{ label: 'Undid "Rename Home to Willkommen"', historyStep: 'undo' }]);
  });

  it('steps nothing when the author declines, and asks nothing when their own words asked to undo', async () => {
    const session = await sessionFor();
    await rename(session, 'Willkommen');
    const declined = await answering(
      session,
      [
        () => [call('t1', 'request_tools', { groups: ['undo_redo'] })],
        () => [call('c1', 'step_history', { direction: 'undo' })],
        () => finish('OK.')
      ],
      'Mach die Überschrift blau.',
      'Cancel'
    );
    expect(declined.question?.text).toBe('Undo “Rename Home to Willkommen”?');
    expect(resultOf(declined.adapter, 'c1')).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringMatching(/did not confirm undoing/) }
    });
    expect(homeTitle(session)).toBe('Willkommen');
    // "Undo my last change" asks in so many words: the step needs no question, though a small model still asks for the tool.
    const asked = await answering(
      session,
      [
        () => [call('t1', 'request_tools', { groups: ['undo_redo'] })],
        () => [call('c1', 'step_history', { direction: 'undo' })],
        () => finish('OK.')
      ],
      'Undo my last change',
      'Undo'
    );
    expect(asked.question).toBeUndefined();
    expect(homeTitle(session)).toBe('Home');
  });

  it('asks before an Undo the pre-turn router opened (#5501), and steps nothing when the author declines', async () => {
    const session = await sessionFor();
    await rename(session, 'Willkommen');
    const routeToolGroups = vi.fn(async () => ['undo_redo']);
    const declined = await answering(
      session,
      [() => [call('c1', 'step_history', { direction: 'undo' })], () => finish('OK.')],
      'Mach die Überschrift blau.',
      'Cancel',
      { routeToolGroups }
    );
    expect(routeToolGroups).toHaveBeenCalledTimes(1);
    // Its tool comes with the first step, the router's reading counting as the model's own: the author is asked.
    expect(offered(declined.adapter, 0)).toContain('step_history');
    expect(menu(declined.adapter, 0)).not.toContain('undo_redo');
    // And the first request says what Undo would take back, as a run that asked for it is told on its next step.
    expect(context(declined.adapter, 0).history).toEqual({ undoTakesBack: 'Rename Home to Willkommen', redoPutsBack: null });
    expect(declined.question?.text).toBe('Undo “Rename Home to Willkommen”?');
    expect(resultOf(declined.adapter, 'c1')).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringMatching(/did not confirm undoing/) }
    });
    expect(homeTitle(session)).toBe('Willkommen');
  });

  it('asks before a Redo, or more than one step, that the author’s "undo" did not name', async () => {
    const session = await sessionFor();
    await rename(session, 'Willkommen');
    const undone = await session.undo();
    expect(undone.ok).toBe(true);
    const redo = await answering(
      session,
      [
        () => [call('t1', 'request_tools', { groups: ['undo_redo'] })],
        () => [call('c1', 'step_history', { direction: 'redo' })],
        () => finish('OK.')
      ],
      'Undo my last change',
      'Cancel'
    );
    expect(redo.question?.text).toBe('Redo “Rename Home to Willkommen”?');
    expect(homeTitle(session)).toBe('Home');
    await rename(session, 'Willkommen');
    await rename(session, 'Bienvenue');
    const two = await answering(
      session,
      [
        () => [call('t1', 'request_tools', { groups: ['undo_redo'] })],
        () => [call('c1', 'step_history', { direction: 'undo', steps: 2 })],
        () => finish('OK.')
      ],
      'Undo my last change',
      'Undo'
    );
    expect(two.question?.text).toBe('Undo “Rename Home to Bienvenue” and the 1 change before it?');
    expect(homeTitle(session)).toBe('Home');
  });

  it('is never offered a control the run cannot be given: a guest’s request has neither', async () => {
    const session = await sessionFor();
    const { adapter, run } = runner(session, [() => finish('OK.')]);
    small(adapter);
    await run(
      'Zeig mir die Seite auf dem Handy.',
      { mode: 'edit', scope: 'site' },
      { guestName: 'Sam', grantId: 'g_1', accept: () => null, check: () => null }
    );
    expect(menu(adapter, 0)).not.toContain('preview');
    expect(menu(adapter, 0)).not.toContain('undo_redo');
  });
});

describe('The AI calls the app SiteOrigin Studio (#5688)', () => {
  const constrained = { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_768 };
  const native = { toolCalling: 'native' as const, contextWindowTokens: 200000 };
  /** The app's old name, alone or in full, or lowercased after SiteOrigin: Page Builder by SiteOrigin, an import source, keeps its own. */
  const OLD_NAME = /(?<!Page |Layout )\bBuilder\b(?![-\w])|SiteOrigin\s+builder/;

  it.each([
    ['a question', 'ask', native],
    ['a question to a constrained local model', 'ask', constrained],
    ['an edit', 'edit', native],
    ['an edit by a constrained local model', 'edit', constrained]
  ] as const)(
    'never calls the app by its old name in the system message and tools of %s, and names it in a question',
    async (_name, mode, capabilities) => {
      const session = await sessionFor();
      const { adapter, run } = runner(session, [() => finish('SiteOrigin Studio.')]);
      const base = adapter.capabilities.bind(adapter);
      adapter.capabilities = () => ({ ...base(), ...capabilities });
      await run(mode === 'ask' ? 'What is this app called?' : 'Add a heading', { mode });
      const req = adapter.requests[0];
      if (mode === 'ask') expect(req.system).toContain('SiteOrigin Studio');
      expect(req.system).not.toMatch(OLD_NAME);
      expect(JSON.stringify(req.tools)).not.toMatch(OLD_NAME);
    }
  );

  it('names SiteOrigin Studio, never the old name, in every help topic, full and short', async () => {
    const { state } = await sessionFor();
    const texts = [
      ...BUILDER_TOPICS.flatMap((topic) => [builderHelp(state, topic), builderHelp(state, topic, true)]),
      inlineBuilderHelp(state, false),
      inlineBuilderHelp(state, true)
    ];
    for (const text of texts) expect(text).not.toMatch(OLD_NAME);
    expect(texts.join('\n')).toContain('SiteOrigin Studio');
  });
});
