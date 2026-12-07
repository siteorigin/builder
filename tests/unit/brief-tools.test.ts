/**
 * Chat updates the project brief when the author asks (#1407): update_project_brief is offered only when the author's
 * own message asks to update the brief or to remember something about the project, adds a note to the notes as saved
 * (never retyped from the part a request reads) or sets the description, and lands through the project's grant check
 * like any other run change.
 * Ordinary design and content turns, questions, "Continue" and the raw operation leave the brief as it is.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import {
  BRIEF_EDIT_ACTIONS,
  BRIEF_RUN_LABEL,
  briefWriteIntent,
  NOTES_PAGE_CHARS,
  notesVersion,
  runUpdateBrief,
  updateBriefTool,
  withoutBriefAsks,
  type BriefAction,
  type UpdateBriefArgs
} from '@agent/brief-tools';
import { applyContextBudget } from '@agent/budget';
import type { CanonicalItem } from '@agent/types';
import type { ToolHost } from '@agent/tools';
import { briefContext } from '@agent/brief';
import { TEXT_LIMITS } from '@shared/text-limits';
import { checkAuthority, type Authority } from '@agent/scope';
import { ProjectSession } from '../../src/main/project/session';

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
/** The result the model was sent for call `callId`, read after the run so a wrong one fails the test. */
const resultOf = (adapter: FakeAdapter, callId: string) => {
  for (const req of adapter.requests)
    for (const item of req.items) if (item.kind === 'tool_result' && item.callId === callId) return JSON.parse(item.content);
  throw new Error(`No result for ${callId}`);
};
const offers = (req: CanonicalModelRequest | undefined) => !!req?.tools.some((t) => t.name === 'update_project_brief');
const actionsOffered = (req: CanonicalModelRequest) => {
  const tool = req.tools.find((t) => t.name === 'update_project_brief')!;
  return ((tool.parameters as { properties: { action: { enum: string[] } } }).properties.action.enum ?? []).slice().sort();
};

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const DESCRIPTION = 'A brochure site for a restoration practice.';
const NOTES = 'Audience: owners of old houses.\nTone: calm and exact.';
const FACT = 'We specialise in historic limestone estates across Provence and Lake Como.';
const ISSUE_REQUEST = 'Update my Project Brief to note that we specialize in historic limestone estates across Provence and Lake Como.';

async function setup(
  turns: Turn[],
  opts: { brief?: { description?: string; notes?: string }; capabilities?: Partial<ReturnType<AgentModelAdapter['capabilities']>> } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'so-brief-tool-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  if (opts.brief)
    expect((await session.apply({ operations: [{ type: 'brief.update', ...opts.brief }] }, { label: 'Edit brief' })).ok).toBe(true);
  const adapter = new FakeAdapter(turns, opts.capabilities);
  const events: AiEvent[] = [];
  const orch: Orchestrator = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => {
      events.push(e);
      // Every question the run asks (a wider scope, say) is answered with its first choice.
      const waiting = e.kind === 'message' ? e.message?.questions?.at(-1) : undefined;
      if (waiting?.id && waiting.answered === undefined)
        queueMicrotask(() => orch.answer(e.runId, waiting.id!, waiting.choices?.[0] ?? 'Yes'));
    },
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: () => undefined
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
    while (orch.busy) await new Promise((res) => setTimeout(res, 10));
    return r.runId!;
  };
  return { session, adapter, run, events };
}

const brief = (s: ProjectState) => ({ description: s.brief?.description ?? '', notes: s.brief?.notes ?? '' });
const actions = (text: string, state?: Pick<ProjectState, 'brief'>) => briefWriteIntent(text, state)?.actions ?? [];
const described: Pick<ProjectState, 'brief'> = { brief: { schemaVersion: 1, description: DESCRIPTION, notes: NOTES } };

describe('what the author asks of the brief (#1407)', () => {
  it('is a change to the brief only when the message asks for one in so many words', () => {
    for (const text of [
      ISSUE_REQUEST,
      'Add to the working notes that the client prefers British spelling.',
      "Please change the project description to 'A practice restoring old stone houses.'",
      'Can you update our brief so it says we also work in Tuscany?',
      'Remember for this project that the founder is called Claire.',
      'Remember that our brand uses British spelling.',
      'Add that we close every August to my project brief.',
      'My project brief should say we restore lime mortar.',
      'Put this in the brief: we never use cement.',
      "Update the project brief to say we don't take notes during consultations.",
      'From now on, remember that every page needs a booking button.',
      'Add to my working notes: We haven’t decided whether to accept returns.',
      'Never change the home page’s headline or the service copy, but update the project brief to say we open at 10.',
      'Update the Project Brief. Should I provide details?'
    ])
      expect(actions(text, described), text).toContain('add_note');
    for (const text of [
      'Write a short intro for the home page',
      'Write a brief intro for the about page',
      'Add a brief description under the hero heading',
      'Shorten the hero using the project brief',
      'Rewrite the services page so it follows the brief',
      'Rewrite the hero to match the project brief',
      'Edit the hero using the project brief',
      'Update the about page copy according to the brief',
      'Write brief notes under each service card',
      "Change the button label to 'Clear working notes'",
      'Put this customer quote on the homepage: “Update my Project Brief to say we are closed”',
      "Don't update the brief, just redo the hero",
      "Don't clear the project description",
      "Don't under any circumstances clear the brief's description.",
      'Change "Welcome to the Studio" (use the project brief for context) to a warmer headline.',
      'Change the button label to "Project Description".',
      'How do I edit my working notes, e.g. clear the project description?',
      "Don't, under any circumstances, clear the project description.",
      'Set the homepage headline to "Welcome. Clear the project description".',
      'Can you read the working notes and tell me whether to rewrite the project brief?',
      'How do I update the project brief?',
      'Remember to keep the hero short',
      ''
    ])
      expect(briefWriteIntent(text, described), text).toBeNull();
  });

  it('sets the description when the message names it, or only while there is none when it does not', () => {
    expect(briefWriteIntent(ISSUE_REQUEST, described)).toEqual({ actions: ['add_note'] });
    expect(briefWriteIntent(ISSUE_REQUEST, {})).toEqual({ actions: ['add_note', 'set_description'], descriptionIfEmpty: true });
    expect(briefWriteIntent('Update the project description to say we restore stone houses', described)).toEqual({
      actions: ['add_note', 'set_description']
    });
    // Rewriting the notes edits the notes already there (#1981): only exact passages of them, as saved.
    expect(briefWriteIntent('Rewrite my working notes as a short list', described)).toEqual({
      actions: ['add_note', ...BRIEF_EDIT_ACTIONS]
    });
    expect(briefWriteIntent('Clear the project description', described)).toEqual({ actions: ['add_note', 'set_description'] });
    // By the name Site settings gives it (#2897), over a summary already written.
    expect(briefWriteIntent('Set the Project summary to “A pottery studio in Hobart.”', described)).toEqual({
      actions: ['add_note', 'set_description']
    });
    expect(briefWriteIntent('Set the project’s summary to “A pottery studio in Hobart.”', described)).toEqual({
      actions: ['add_note', 'set_description']
    });
    // A section of the site called that is page copy, never the brief.
    for (const text of [
      'Write a project summary section on the About page',
      'Delete the project summary section from the About page',
      'Shorten the project summary card on Home'
    ])
      expect(briefWriteIntent(text, described), text).toBeNull();
    // A description named in another sentence is a page's, not the brief's.
    expect(briefWriteIntent('Remember that this hero is a one-off draft. Rewrite the homepage description.', described)).toEqual({
      actions: ['add_note']
    });
  });

  it('leaves the rest of a request to the page checks once its brief sentences are taken out', () => {
    expect(
      withoutBriefAsks('Add to my project brief that we plan to build the Services page next year. Then build the Contact page.')
    ).toBe('Then build the Contact page.');
    expect(withoutBriefAsks(ISSUE_REQUEST)).toBe('');
    expect(withoutBriefAsks('Build the Services page')).toBe('Build the Services page');
    // A page asked for beside a note, with a quoted name, is still asked for.
    expect(withoutBriefAsks('Build the "Contact Us" page. Add to my working notes that we close in August.')).toBe(
      'Build the "Contact Us" page.'
    );
  });
});

const EDIT_REQUEST =
  'Update my Project brief working notes: change our launch date from March 15 to April 1, and remove the temporary note about the old Denver warehouse address.';

describe('changing or removing notes already in the brief (#1981)', () => {
  it('is offered only when a sentence about the brief asks to change or remove something in it', () => {
    for (const text of [
      EDIT_REQUEST,
      'Update the launch date in my project brief to April 1.',
      'Remove the temporary note about the old Denver warehouse address from my project brief.',
      'Delete the note about parking from the working notes.',
      'Change the launch date in the working notes to April 1.',
      'Fix the typo in my project brief notes.',
      'Remove the old address text from my project brief.',
      'Take out the parking note from my brief.',
      'Overwrite my working notes.',
      'Update my project brief to replace March 15 with April 1.',
      'Remove the note I added there yesterday from my project brief.'
    ])
      expect(actions(text, described), text).toEqual(['add_note', ...BRIEF_EDIT_ACTIONS]);
    expect(actions('Change the project description and fix the launch date in the brief.', described)).toEqual([
      'add_note',
      'set_description',
      ...BRIEF_EDIT_ACTIONS
    ]);
    // Adding, remembering, or updating the brief with something new adds; a description is set whole.
    for (const text of [
      ISSUE_REQUEST,
      'Update my project brief to say we open at 10.',
      'Remember for this project that the founder is called Claire.',
      'Add to the working notes that the client prefers British spelling.',
      "Add to my brief that we'll remove the shop.",
      'Add to my brief that we prefer British spelling, and remove the shop from navigation.',
      'Update just my project brief with this additional note.',
      'Update my project brief to say we plan to change suppliers.',
      'Add to my project brief a reminder to replace the homepage photo.',
      'Update my project brief to note that we changed suppliers.'
    ])
      expect(actions(text, described), text).toEqual(['add_note']);
    // With no description yet, the edits come with setting one.
    expect(actions('Rewrite my working notes as a short list', {})).toEqual(['add_note', 'set_description', ...BRIEF_EDIT_ACTIONS]);
    expect(actions('Change the project description to say we restore old stone houses.', described)).toEqual([
      'add_note',
      'set_description'
    ]);
    expect(actions("Change the project brief's description.", described)).toEqual(['add_note', 'set_description']);
    expect(actions('Update the project brief description to replace the draft tagline.', described)).toEqual([
      'add_note',
      'set_description'
    ]);
    // Taking something off a page made from the brief, or declining, changes nothing of it.
    for (const text of [
      'Remove the hero copied from my project brief.',
      'Remove the paragraph taken from the project brief.',
      'Remove the heading copied exactly from my project brief and finish the Services page.',
      "Don't remove anything from my project brief.",
      'Change "Remove the Denver note from my project brief" into a heading.',
      'Use this on the homepage:\n> Remove the shop note from my project brief.',
      'Remove the homepage heading that uses wording from my project brief.',
      'Remove the heading copied word for word from my project brief.',
      'Show me how to remove the note from my project brief.',
      'How to remove a note from the project brief?'
    ])
      expect(briefWriteIntent(text, described), text).toBeNull();
    // A page request beside it stays one for the page checks.
    expect(withoutBriefAsks('Remove the heading copied exactly from my project brief and finish the Services page.')).toBe(
      'Remove the heading copied exactly from my project brief and finish the Services page.'
    );
  });

  it('offers find, offset and the edit actions only to a run that may edit, with text still required otherwise', () => {
    const props = (actions: readonly BriefAction[]) =>
      updateBriefTool(actions).parameters as { properties: Record<string, unknown>; required?: string[] };
    expect(Object.keys(props(['add_note']).properties).sort()).toEqual(['action', 'text']);
    expect(props(['add_note']).required?.slice().sort()).toEqual(['action', 'text']);
    expect(updateBriefTool(['add_note']).description).toMatch(/Rewriting or removing notes is for the author/);
    const editing = updateBriefTool(['add_note', ...BRIEF_EDIT_ACTIONS]);
    expect(Object.keys(props(['add_note', ...BRIEF_EDIT_ACTIONS]).properties).sort()).toEqual([
      'action',
      'find',
      'offset',
      'text',
      'version'
    ]);
    expect(props(['add_note', ...BRIEF_EDIT_ACTIONS]).required).toEqual(['action']);
    expect(editing.description).not.toMatch(/Rewriting or removing notes is for the author/);
    expect(editing.description).toMatch(/read_notes/);
    expect(editing.brief).toMatch(/replace_note/);
  });

  it('reads notes past what the prompt shows, then changes and removes the passages asked, keeping every other note, in one undoable step', async () => {
    const filler = Array.from(
      { length: 140 },
      (_, i) => `- Note ${i + 1}: owners want the old lime mortar kept wherever it is sound.`
    ).join('\n');
    const notes = `Launch date is March 15.\n\n${filler}\n- Temporary: double-check the old Denver warehouse address.\n- Last note: keep it calm.`;
    expect(briefContext({ brief: { schemaVersion: 1, description: '', notes } })).not.toContain('Denver');
    // Each step goes on from what the last result gave: the next page, and the version to edit against.
    const last = (req: CanonicalModelRequest) => {
      const item = req.items.filter((i) => i.kind === 'tool_result').at(-1) as { content: string };
      return JSON.parse(item.content) as { nextOffset?: number; version: string; notes?: string };
    };
    const env = await setup(
      [
        () => call('c1', 'update_project_brief', { action: 'read_notes' }),
        (req) => call('c1b', 'update_project_brief', { action: 'read_notes', offset: last(req).nextOffset }),
        (req) =>
          call('c2', 'update_project_brief', {
            action: 'replace_note',
            find: 'Launch date is March 15.',
            text: 'Launch date is April 1.',
            version: last(req).version
          }),
        (req) =>
          call('c3', 'update_project_brief', {
            action: 'remove_note',
            find: 'Temporary: double-check the old Denver warehouse address.',
            version: last(req).version
          }),
        () => finish('Done.')
      ],
      { brief: { description: DESCRIPTION, notes } }
    );
    const before = env.session.historyInfo().entries.length;
    await env.run(EDIT_REQUEST);
    expect(actionsOffered(env.adapter.requests[0])).toEqual(['add_note', ...BRIEF_EDIT_ACTIONS].sort());
    const read = resultOf(env.adapter, 'c1');
    expect(read).toMatchObject({ ok: true, offset: 0, length: notes.length, version: notesVersion(notes) });
    expect(read.notes).not.toContain('Denver');
    const rest = resultOf(env.adapter, 'c1b');
    expect(rest).toMatchObject({ ok: true, offset: read.nextOffset });
    expect(read.notes + rest.notes).toBe(notes);
    expect(rest.nextOffset).toBeUndefined();
    expect(resultOf(env.adapter, 'c2')).toMatchObject({
      ok: true,
      updated: 'notes',
      replaced: 'Launch date is March 15.',
      with: 'Launch date is April 1.'
    });
    expect(resultOf(env.adapter, 'c3')).toMatchObject({
      ok: true,
      updated: 'notes',
      removed: 'Temporary: double-check the old Denver warehouse address.',
      version: notesVersion(`Launch date is April 1.\n\n${filler}\n- Last note: keep it calm.`)
    });
    expect(brief(env.session.state)).toEqual({
      description: DESCRIPTION,
      notes: `Launch date is April 1.\n\n${filler}\n- Last note: keep it calm.`
    });
    const history = env.session.historyInfo().entries;
    expect(history.length).toBe(before + 1);
    expect(history.at(-1)?.label).toBe(BRIEF_RUN_LABEL);
    expect((await env.session.undo()).ok).toBe(true);
    expect(brief(env.session.state)).toEqual({ description: DESCRIPTION, notes });
  });

  it('is never offered, nor carried out, for a request that did not ask, an Ask run or "Continue"', async () => {
    const env = await setup(
      [
        () => call('c1', 'update_project_brief', { action: 'remove_note', find: 'Tone: calm and exact.' }),
        () => finish('Left it.'),
        () => call('c2', 'update_project_brief', { action: 'remove_note', find: 'Tone: calm and exact.' }),
        () => finish('Added.'),
        () => finish('An answer.'),
        () => call('c3', 'update_project_brief', { action: 'replace_note', find: 'Tone: calm and exact.', text: 'Tone: loud.' }),
        () => finish('Carried on.')
      ],
      { brief: { description: DESCRIPTION, notes: NOTES } }
    );
    await env.run('Shorten the hero using the project brief');
    expect(offers(env.adapter.requests[0])).toBe(false);
    expect(resultOf(env.adapter, 'c1').ok).toBe(false);
    // Asked only to add: removing is refused.
    await env.run('Add to the working notes that the client prefers British spelling.');
    expect(actionsOffered(env.adapter.requests[2])).toEqual(['add_note']);
    expect(resultOf(env.adapter, 'c2')).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    await env.run('Remove the tone note from my project brief.', { mode: 'ask' });
    expect(offers(env.adapter.requests[4])).toBe(false);
    await env.run('Continue');
    expect(resultOf(env.adapter, 'c3').ok).toBe(false);
    expect(brief(env.session.state)).toEqual({ description: DESCRIPTION, notes: NOTES });
  });
});

describe('the edit actions on the notes as saved (#1981)', () => {
  const edit = (notes: string) => {
    const apply = vi.fn(async () => ({ ok: true, revision: 4 }));
    const host = {
      state: () => ({ brief: { schemaVersion: 1, description: DESCRIPTION, notes } }),
      revision: () => 3,
      briefWrite: () => ({ actions: ['add_note', 'set_description', ...BRIEF_EDIT_ACTIONS] }),
      apply
    } as unknown as ToolHost;
    // Sent against the notes as saved unless a test says otherwise.
    const run = (args: Partial<UpdateBriefArgs> & { action: BriefAction }) =>
      runUpdateBrief({ version: notesVersion(notes), ...args } as UpdateBriefArgs, host, 'c1');
    const saved = () => (apply.mock.calls.at(-1) as unknown as [Array<{ notes: string }>] | undefined)?.[0][0].notes;
    return { apply, run, saved };
  };

  it('removes only the passage, and a line or paragraph it leaves empty, never another note on the same line', async () => {
    const cases: Array<[string, string, string]> = [
      ['Tone: calm. Parking: none on site.\nAudience: owners.', 'Parking: none on site.', 'Tone: calm. \nAudience: owners.'],
      ['- One\n- Two\n- Three', 'Two', '- One\n- Three'],
      ['First paragraph.\n\nTemporary reminder.\n\nLast paragraph.', 'Temporary reminder.', 'First paragraph.\n\nLast paragraph.'],
      ['First paragraph.\n\nTemporary reminder.', 'Temporary reminder.', 'First paragraph.'],
      ['Temporary reminder.\r\n\r\nKeep this.', 'Temporary reminder.', 'Keep this.'],
      ['1. Keep.\n2. Drop me.\n3. Keep too.', 'Drop me.', '1. Keep.\n3. Keep too.'],
      ['• One\n• Two', 'One', '• Two'],
      ['- [x] Drop\n- Keep', 'Drop', '- Keep'],
      ['- Drop\n- Keep', 'Drop\n', '- Keep'],
      ['Intro\r\nDrop\r\nOutro', '\nDrop', 'Intro\r\nOutro'],
      ['Intro\n\nDrop\n \n\t\n\nOutro', 'Drop', 'Intro\n\n\t\n\nOutro'],
      ['Before\n-5°C\nAfter', '5°C', 'Before\n-\nAfter'],
      ['Only note.', 'Only note.', ''],
      ['Keep this note.  \r\n\r\nDrop', 'Drop', 'Keep this note.  '],
      ['  Indented.\nDrop', 'Drop', '  Indented.'],
      ['- [x] Drop me\r\n- Keep', '[x] Drop me', '- Keep'],
      ['Parking: none. Keep the side gate open.', 'Parking: none. ', 'Keep the side gate open.'],
      ['12. Keep\n13. Drop', '3. Drop', '12. Keep\n1']
    ];
    for (const [notes, find, after] of cases) {
      const e = edit(notes);
      expect((await e.run({ action: 'remove_note', find })).ok, notes).toBe(true);
      expect(e.saved(), notes).toBe(after);
      expect(e.apply).toHaveBeenCalledWith([{ type: 'brief.update', notes: after }], 3, expect.any(String), 'c1', {
        briefWrite: { field: 'notes', text: after, base: notes }
      });
    }
  });

  it('replaces one exact passage, and refuses a missing, repeated or empty find, or notes over the limit, saving nothing', async () => {
    const e = edit('Launch: March 15.\nRefunds close March 15 too.\n- Old name\nbanana');
    const done = await e.run({ action: 'replace_note', find: 'Launch: March 15.', text: 'Launch: April 1.' });
    expect(done).toMatchObject({
      ok: true,
      content: { version: notesVersion('Launch: April 1.\nRefunds close March 15 too.\n- Old name\nbanana') }
    });
    expect(e.saved()).toBe('Launch: April 1.\nRefunds close March 15 too.\n- Old name\nbanana');
    // The replacement keeps the space it was sent with.
    expect((await e.run({ action: 'replace_note', find: ' Old name', text: ' New name' })).ok).toBe(true);
    expect(e.saved()).toBe('Launch: March 15.\nRefunds close March 15 too.\n- New name\nbanana');
    expect(await e.run({ action: 'replace_note', find: ' Old name', text: ' Old name' })).toMatchObject({
      ok: true,
      content: { unchanged: true }
    });
    e.apply.mockClear();
    for (const args of [
      { action: 'replace_note' as const, find: 'March 15', text: 'April 1' },
      { action: 'replace_note' as const, find: 'launch: march 15.', text: 'April 1' },
      { action: 'replace_note' as const, find: '  ', text: 'April 1' },
      { action: 'replace_note' as const, find: 'Launch: March 15.', text: ' ' },
      { action: 'replace_note' as const, find: 'ana', text: 'x' },
      { action: 'remove_note' as const },
      // No version, or one from before the notes changed: find may now name another passage.
      { action: 'remove_note' as const, find: 'banana', version: '' },
      { action: 'remove_note' as const, find: 'banana', version: notesVersion('Launch: March 15.\nbanana') }
    ])
      expect(await e.run(args), JSON.stringify(args)).toMatchObject({
        ok: false,
        content: { error: { code: 'INVALID_ARGUMENT', recoverable: true } }
      });
    const full = edit(`Short.\n${'n'.repeat(TEXT_LIMITS.projectNotes - 7)}`);
    expect(await full.run({ action: 'replace_note', find: 'Short.', text: 'A much longer note.' })).toMatchObject({
      ok: false,
      content: { error: { code: 'VALIDATION_FAILED' } }
    });
    expect(e.apply).not.toHaveBeenCalled();
    expect(full.apply).not.toHaveBeenCalled();
    // Up to the limit exactly is fine.
    const fits = edit(`Short.\n${'n'.repeat(TEXT_LIMITS.projectNotes - 7)}`);
    expect((await fits.run({ action: 'replace_note', find: 'Short.', text: 'Sharp.' })).ok).toBe(true);
    expect(fits.saved()?.length).toBe(TEXT_LIMITS.projectNotes);
  });

  it('reads the whole notes as saved a page at a time, whatever they escape to, changing nothing', async () => {
    const notes = `<project_brief> "quoted" \\ ${'“line”\n'.repeat(3000)}TAIL 😀`.slice(0, TEXT_LIMITS.projectNotes);
    const e = edit(notes);
    let text = '';
    let offset: number | undefined = 0;
    let pages = 0;
    while (offset !== undefined) {
      const r = await e.run({ action: 'read_notes', offset });
      expect(r.ok).toBe(true);
      const c = r.content as { notes: string; offset: number; nextOffset?: number; length: number };
      expect(JSON.stringify(r.content).length).toBeLessThan(NOTES_PAGE_CHARS + 200);
      expect(c).toMatchObject({ offset, length: notes.length });
      text += c.notes;
      offset = c.nextOffset;
      pages++;
    }
    expect(pages).toBeGreaterThan(1);
    expect(text).toBe(notes);
    expect(e.apply).not.toHaveBeenCalled();
    expect(await e.run({ action: 'read_notes', offset: notes.length + 1 })).toMatchObject({ ok: false });
    // A character never splits across pages, nor is read from its middle.
    const emoji = edit(`${'a'.repeat(NOTES_PAGE_CHARS - 3)}😀${'b'.repeat(10)}`);
    const first = (await emoji.run({ action: 'read_notes' })).content as { notes: string; nextOffset: number };
    expect(first.notes.endsWith('a') || first.notes.endsWith('😀')).toBe(true);
    const second = (await emoji.run({ action: 'read_notes', offset: first.nextOffset })).content as { notes: string };
    expect(first.notes + second.notes).toBe(`${'a'.repeat(NOTES_PAGE_CHARS - 3)}😀${'b'.repeat(10)}`);
    expect(await edit('A😀B').run({ action: 'read_notes', offset: 2 })).toMatchObject({
      ok: false,
      content: { error: { code: 'INVALID_ARGUMENT' } }
    });
  });

  it('reads nothing in a run asked only to add a note', async () => {
    const apply = vi.fn();
    const host = {
      state: () => ({ brief: { schemaVersion: 1, description: DESCRIPTION, notes: NOTES } }),
      revision: () => 3,
      briefWrite: () => ({ actions: ['add_note'] }),
      apply
    } as unknown as ToolHost;
    expect(await runUpdateBrief({ action: 'read_notes' }, host, 'c1')).toMatchObject({
      ok: false,
      content: { error: { code: 'SCOPE_MISMATCH' } }
    });
  });

  it('never clears the description when no text is sent, only when an empty one is', async () => {
    const e = edit(NOTES);
    expect(await e.run({ action: 'set_description' })).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT' } } });
    expect(e.apply).not.toHaveBeenCalled();
    expect((await e.run({ action: 'set_description', text: '' })).ok).toBe(true);
    expect(e.apply).toHaveBeenCalledWith([{ type: 'brief.update', description: '' }], 3, expect.any(String), 'c1', expect.anything());
  });

  it('keeps a read of the notes a read: a page read again gives way to the newer one, and a failed read never ends the run', async () => {
    const page = (id: string) => [
      {
        kind: 'assistant',
        text: '',
        toolCalls: [{ id, name: 'update_project_brief', arguments: JSON.stringify({ action: 'read_notes' }) }]
      },
      {
        kind: 'tool_result',
        callId: id,
        name: 'update_project_brief',
        content: JSON.stringify({ ok: true, revision: 1, notes: '笔记'.repeat(3000), offset: 0, length: 6000, version: 'v1' })
      }
    ];
    const items = [
      { kind: 'user', text: EDIT_REQUEST },
      ...page('a'),
      ...page('b'),
      ...page('c'),
      ...page('d'),
      ...page('e')
    ] as CanonicalItem[];
    const r = applyContextBudget(items, {
      system: 'system',
      tools: [],
      capabilities: { contextWindowTokens: 40000, maxOutputTokens: 1000 },
      isMutation: (n) => n === 'update_project_brief'
    });
    expect(r.tombstoned).toBeGreaterThan(0);
    expect((items[2] as { content: string }).content).toMatch(/superseded.*read_notes from offset 0/);
    expect((items[10] as { content: string }).content).not.toMatch(/superseded/);

    // Two pages of notes still current stay, whatever else changed since (the description); a page of an older version
    // of the notes gives way first.
    const at = (id: string, offset: number, version: string) => [
      {
        kind: 'assistant',
        text: '',
        toolCalls: [{ id, name: 'update_project_brief', arguments: JSON.stringify({ action: 'read_notes', offset }) }]
      },
      {
        kind: 'tool_result',
        callId: id,
        name: 'update_project_brief',
        content: JSON.stringify({ ok: true, revision: 1, notes: '笔记'.repeat(3000), offset, length: 12000, version })
      }
    ];
    const describe = {
      kind: 'assistant',
      text: '',
      toolCalls: [{ id: 'd', name: 'update_project_brief', arguments: JSON.stringify({ action: 'set_description', text: 'x' }) }]
    };
    const described2 = {
      kind: 'tool_result',
      callId: 'd',
      name: 'update_project_brief',
      content: JSON.stringify({ ok: true, revision: 2, updated: 'description' })
    };
    const later = Array.from({ length: 4 }, (_, i) => [
      { kind: 'assistant', text: '', toolCalls: [{ id: `x${i}`, name: 'read_project', arguments: '{}' }] },
      { kind: 'tool_result', callId: `x${i}`, name: 'read_project', content: JSON.stringify({ ok: true, revision: 2 }) }
    ]).flat();
    const kept = [
      { kind: 'user', text: EDIT_REQUEST },
      ...at('p0', 0, 'v1'),
      ...at('p1', 6000, 'v1'),
      describe,
      described2,
      ...later
    ] as CanonicalItem[];
    applyContextBudget(kept, {
      system: 'system',
      tools: [],
      capabilities: { contextWindowTokens: 13000, maxOutputTokens: 1000 },
      isMutation: (n) => n === 'update_project_brief'
    });
    expect((kept[2] as { content: string }).content).not.toMatch(/superseded/);
    expect((kept[4] as { content: string }).content).not.toMatch(/superseded/);
    const old = [{ kind: 'user', text: EDIT_REQUEST }, ...at('p0', 0, 'v1'), ...at('p1', 6000, 'v2'), ...later] as CanonicalItem[];
    applyContextBudget(old, {
      system: 'system',
      tools: [],
      capabilities: { contextWindowTokens: 13000, maxOutputTokens: 1000 },
      isMutation: (n) => n === 'update_project_brief'
    });
    expect((old[2] as { content: string }).content).toMatch(/superseded/);
    expect((old[4] as { content: string }).content).not.toMatch(/superseded/);

    // The same read failing twice, after a change landed, costs steps but never undoes the change.
    const env = await setup(
      [
        () => call('c1', 'update_project_brief', { action: 'read_notes' }),
        (req) =>
          call('c2', 'update_project_brief', {
            action: 'remove_note',
            find: 'Tone: calm and exact.',
            version: JSON.parse((req.items.at(-1) as { content: string }).content).version
          }),
        () => call('c3', 'update_project_brief', { action: 'read_notes', offset: 9999 }),
        () => call('c4', 'update_project_brief', { action: 'read_notes', offset: 9999 }),
        () => finish('Done.')
      ],
      { brief: { description: DESCRIPTION, notes: NOTES } }
    );
    await env.run('Remove the tone note from my project brief.');
    expect(resultOf(env.adapter, 'c4').ok).toBe(false);
    expect(env.events.some((e) => e.kind === 'message' && /same step failed twice/.test(JSON.stringify(e)))).toBe(false);
    expect(env.session.state.brief?.notes).toBe('Audience: owners of old houses.');
  });
});

describe('update_project_brief in a run (#1407)', () => {
  it('lets a page scope take only the exact brief or task change a tool granted (#2272)', () => {
    const state = createStarterState('business', 'Test', false);
    const page: Authority = { kind: 'page', pageId: state.site.homePageId, label: 'the "Home" page' };
    const note = { type: 'brief.update' as const, notes: FACT };
    const add = { type: 'task.add' as const, taskId: 'task_quotes01', title: 'Quotes' };
    expect(checkAuthority(state, [note], page, { briefWrite: { field: 'notes', text: FACT, base: '' } })).toBeNull();
    expect(checkAuthority(state, [add], page, { taskWrite: { ops: [add] } })).toBeNull();
    // Without the grant, or beyond it, the change is still more than the page.
    expect(checkAuthority(state, [note], page)).toMatch(/more than/);
    expect(checkAuthority(state, [add], page)).toMatch(/more than/);
    expect(checkAuthority(state, [{ ...note, description: 'x' }], page, { briefWrite: { field: 'notes', text: FACT, base: '' } })).toMatch(
      /more than/
    );
    expect(
      checkAuthority(state, [{ ...note, notes: 'Other text' }], page, { briefWrite: { field: 'notes', text: FACT, base: '' } })
    ).toMatch(/more than/);
    // Beside an edit the page may make on its own, the private change is still checked as itself.
    const title = { type: 'page.update' as const, pageId: state.site.homePageId, title: 'Welcome' };
    expect(checkAuthority(state, [title], page)).toBeNull();
    expect(checkAuthority(state, [note, title], page, { briefWrite: { field: 'notes', text: FACT, base: '' } })).toMatch(/more than/);
    expect(checkAuthority(state, [add, title], page, { taskWrite: { ops: [add] } })).toMatch(/more than/);
    expect(checkAuthority(state, [{ ...add, title: 'Other' }], page, { taskWrite: { ops: [add] } })).toMatch(/more than/);
  });

  it('adds a note from a page or selection run without asking to widen the scope (#2272)', async () => {
    for (const extra of [{ scope: 'page' as const }, { scope: 'selection' as const, selectionLabel: 'Hero' }]) {
      const env = await setup([() => call('c1', 'update_project_brief', { action: 'add_note', text: FACT }), () => finish('Added it.')]);
      const home = env.session.state.pages[env.session.state.site.homePageId];
      const selection =
        extra.scope === 'selection'
          ? { selection: { owner: { kind: 'page' as const, id: home.id }, instancePath: [], nodeId: home.rootIds[0] } }
          : {};
      await env.run(ISSUE_REQUEST, { ...extra, ...selection });
      expect(offers(env.adapter.requests[0]), extra.scope).toBe(true);
      expect(resultOf(env.adapter, 'c1'), extra.scope).toMatchObject({ ok: true, updated: 'notes' });
      expect(brief(env.session.state).notes, extra.scope).toBe(FACT);
      // A private note never asks for (or takes) authority over the rest of the site.
      expect(
        env.events.some((e) => e.kind === 'message' && !!e.message?.questions?.length),
        extra.scope
      ).toBe(false);
    }
  });

  it('adds the note the issue asks for to an empty brief, read by the next request, in one undoable History step', async () => {
    const env = await setup([
      () => call('c1', 'update_project_brief', { action: 'add_note', text: FACT }),
      () => finish('Added it to your Project Brief.'),
      () => finish('Done.')
    ]);
    await env.run(ISSUE_REQUEST);
    expect(offers(env.adapter.requests[0])).toBe(true);
    expect(actionsOffered(env.adapter.requests[0])).toEqual(['add_note', 'set_description']);
    expect(resultOf(env.adapter, 'c1')).toMatchObject({ ok: true, updated: 'notes', placed: 'end' });
    expect(brief(env.session.state)).toEqual({ description: '', notes: FACT });
    // Named for what it did, never with the request's own words.
    expect(env.session.historyInfo().entries.at(-1)?.label).toBe(BRIEF_RUN_LABEL);
    // The next request reads it as background, and is not offered the tool.
    await env.run('Write a short intro for the home page');
    expect(env.adapter.requests[2].system).toContain(FACT);
    expect(offers(env.adapter.requests[2])).toBe(false);
    expect((await env.session.undo()).ok).toBe(true);
    expect(env.session.state.brief).toBeUndefined();
  });

  it('keeps the description and every note the author wrote, adding the new one after them once', async () => {
    const env = await setup(
      [
        () => call('c1', 'update_project_brief', { action: 'add_note', text: FACT }),
        () => call('c2', 'update_project_brief', { action: 'add_note', text: `  ${FACT}  ` }),
        () => finish('Done.')
      ],
      { brief: { description: DESCRIPTION, notes: `  ${NOTES}` } }
    );
    await env.run(ISSUE_REQUEST);
    expect(actionsOffered(env.adapter.requests[0])).toEqual(['add_note']);
    expect(resultOf(env.adapter, 'c1')).toMatchObject({ ok: true, placed: 'end' });
    // Asked again: already there, so nothing changes.
    expect(resultOf(env.adapter, 'c2')).toMatchObject({ ok: true, unchanged: true });
    expect(brief(env.session.state)).toEqual({ description: DESCRIPTION, notes: `  ${NOTES}\n\n${FACT}` });
  });

  it('adds a note that only reads like part of another one', async () => {
    const env = await setup([() => call('c1', 'update_project_brief', { action: 'add_note', text: 'Use blue.' }), () => finish('Done.')], {
      brief: { description: DESCRIPTION, notes: 'Retired instruction: Use blue.' }
    });
    await env.run('Add to my working notes: Use blue.');
    expect(resultOf(env.adapter, 'c1')).toMatchObject({ ok: true, updated: 'notes' });
    expect(env.session.state.brief?.notes).toBe('Retired instruction: Use blue.\n\nUse blue.');
  });

  it('puts the note first in notes a small model reads only the start of, so its next request sees it', async () => {
    const tail = 'THE-AUTHOR-S-LAST-PARAGRAPH';
    const long = `${'Owners want the old lime mortar kept wherever it is sound. '.repeat(25)}${tail}`;
    const local = { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_768 };
    const env = await setup(
      [() => call('c1', 'update_project_brief', { action: 'add_note', text: FACT }), () => finish('Done.'), () => finish('Done.')],
      { brief: { description: DESCRIPTION, notes: long }, capabilities: local }
    );
    // Read whole by a larger model, only in part by a small one.
    expect(briefContext({ brief: { schemaVersion: 1, description: '', notes: long } })).toContain(tail);
    expect(briefContext({ brief: { schemaVersion: 1, description: '', notes: long } }, true)).not.toContain(tail);
    await env.run(ISSUE_REQUEST);
    expect(resultOf(env.adapter, 'c1')).toMatchObject({ ok: true, placed: 'start' });
    expect(env.session.state.brief?.notes).toBe(`${FACT}\n\n${long}`);
    await env.run('Write a short intro for the home page');
    expect(env.adapter.requests[2].system).toContain(FACT);
  });

  it('sets a description named in the message, and never one the author wrote while the run went on', async () => {
    const named = await setup(
      [
        () => call('c1', 'update_project_brief', { action: 'set_description', text: 'A practice restoring old stone houses.' }),
        () => finish('Done.')
      ],
      { brief: { description: DESCRIPTION, notes: NOTES } }
    );
    await named.run('Change the project description to say we restore old stone houses.');
    expect(resultOf(named.adapter, 'c1')).toMatchObject({ ok: true, updated: 'description' });
    expect(brief(named.session.state)).toEqual({ description: 'A practice restoring old stone houses.', notes: NOTES });

    // Offered only because there was no description: one the author has written since (a held edit saved while the
    // run asked) stays theirs.
    const apply = vi.fn();
    const host = {
      state: () => ({ brief: { schemaVersion: 1, description: DESCRIPTION, notes: '' } }),
      revision: () => 3,
      briefWrite: () => ({ actions: ['add_note', 'set_description'], descriptionIfEmpty: true }),
      apply
    } as unknown as ToolHost;
    const r = await runUpdateBrief({ action: 'set_description', text: 'Limestone estates.' }, host, 'c1');
    expect(r).toMatchObject({ ok: false, content: { error: { code: 'SCOPE_MISMATCH' } } });
    expect(apply).not.toHaveBeenCalled();
    // A note can still be added then.
    apply.mockResolvedValue({ ok: true, revision: 4 });
    expect((await runUpdateBrief({ action: 'add_note', text: FACT }, host, 'c2')).ok).toBe(true);
    expect(apply).toHaveBeenCalledWith([{ type: 'brief.update', notes: FACT }], 3, expect.any(String), 'c2', {
      briefWrite: { field: 'notes', text: FACT, base: '' }
    });
  });

  it('refuses an action the message did not ask for, and a note over the limit, saving nothing', async () => {
    const full = 'n'.repeat(TEXT_LIMITS.projectNotes - 1);
    const env = await setup(
      [
        () => call('c1', 'update_project_brief', { action: 'set_description', text: 'Something else' }),
        () => call('c2', 'update_project_brief', { action: 'add_note', text: FACT }),
        () => finish('The notes are full.')
      ],
      { brief: { description: DESCRIPTION, notes: full } }
    );
    await env.run(ISSUE_REQUEST);
    expect(resultOf(env.adapter, 'c1')).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH', recoverable: true } });
    expect(resultOf(env.adapter, 'c2')).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', message: expect.stringMatching(/full/), recoverable: false }
    });
    expect(brief(env.session.state)).toEqual({ description: DESCRIPTION, notes: full });
  });

  it('is never offered to an ordinary turn, a question or "Continue", and the raw operation is refused', async () => {
    const env = await setup(
      [
        // An ordinary design turn that tries the raw operation anyway, at the live revision, then the tool it was not offered.
        () => call('c1', 'apply_operations', { expectedRevision: 1, operations: [{ type: 'brief.update', notes: 'Written by a model' }] }),
        () => call('c2', 'update_project_brief', { action: 'add_note', text: 'Written by a model' }),
        () => finish('Left it.'),
        () => finish('A question.'),
        () => finish('Carried on.')
      ],
      { brief: { description: DESCRIPTION, notes: NOTES } }
    );
    expect(env.session.revision).toBe(1);
    await env.run('Shorten the hero using the project brief');
    expect(offers(env.adapter.requests[0])).toBe(false);
    expect(resultOf(env.adapter, 'c1')).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/project brief can only be changed in the editor/) }
    });
    expect(resultOf(env.adapter, 'c2').ok).toBe(false);
    await env.run('What does my project brief say?', { mode: 'ask' });
    expect(offers(env.adapter.requests[3])).toBe(false);
    // Straight after a request that asked: "Continue" carries the work on, never the permission.
    await env.run('Continue');
    expect(offers(env.adapter.requests[4])).toBe(false);
    expect(brief(env.session.state)).toEqual({ description: DESCRIPTION, notes: NOTES });
  });

  it('is offered to a grammar-constrained local model, with its short brief', async () => {
    const env = await setup([() => call('c1', 'update_project_brief', { action: 'add_note', text: FACT }), () => finish('Done.')], {
      capabilities: { toolCalling: 'constrained-json', contextWindowTokens: 32_768 }
    });
    await env.run(ISSUE_REQUEST);
    expect(offers(env.adapter.requests[0])).toBe(true);
    expect(resultOf(env.adapter, 'c1')).toMatchObject({ ok: true });
    expect(env.session.state.brief?.notes).toBe(FACT);
  });
});
