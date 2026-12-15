/**
 * Studio Help in the startup chat (#5814, src/main/startup-help-tools.ts): asked how to do something on Welcome, with no
 * project open and no theme installed, the assistant searches the manual, reads the section that fits and answers from
 * it, and its answer carries that section's reference. Nothing a search, a failure or the model's own words name is
 * ever carried, nor anything read by a run that was stopped. Every model here is a fake: nothing is sent anywhere.
 */
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it, vi } from 'vitest';
import { MIN_OUTPUT_TOKENS } from '@agent/budget';
import { envelopeSchema, parseEnvelope } from '@agent/constrained';
import { HELP_RUN_SEARCHES, READ_HELP, SEARCH_HELP, type HelpLibrary } from '@agent/help-tools';
import { STARTUP_SYSTEM_PROMPT } from '@agent/startup-design-tools';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import { designInventory, type DesignInventory } from '@catalogue/design-inventory';
import { getTheme } from '@catalogue/index';
import type { ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { compileHelp } from '@shared/help-docs/bundle';
import { readHelpCorpus } from '@shared/help-docs/corpus';
import { readHelpSection } from '@shared/help-docs/reader';
import { searchHelp } from '@shared/help-docs/search';
import type { HelpReadResult } from '@shared/help-docs/types';
import type { StartupChatAssistantMessage, StartupChatEvent } from '@shared/startup-chat';
import { createBundledModel, type BundledModelRuntime } from '../../src/main/bundled-model';
import { createStartupChat, MAX_TOOL_CALLS } from '../../src/main/startup-chat';
import { startupHelpTools } from '../../src/main/startup-help-tools';
// The article the app ships, so what Welcome answers from is what an author can read.
import WORDPRESS from '../../documentation/en/importing/wordpress.md?raw';
import VERSIONS from '../../documentation/en/history/versions.md?raw';

const NEW = 'importing.wordpress#new-project';
const EXISTING = 'importing.wordpress#existing-project';
const NEW_HEADING = 'Start a new project from WordPress';
const EXISTING_HEADING = 'Import into this project';

const corpus = readHelpCorpus([
  { path: 'en/importing/wordpress.md', source: WORDPRESS },
  { path: 'en/history/versions.md', source: VERSIONS }
]);
if (corpus.problems.length) throw new Error(`The articles have problems: ${JSON.stringify(corpus.problems)}`);
const HELP = compileHelp(corpus);

const manual = () =>
  ({
    search: vi.fn(async (query) => searchHelp(HELP, query)),
    read: vi.fn(async (ref, locale) => readHelpSection(HELP.content, ref, locale))
  }) satisfies HelpLibrary;

type Row = { section: string; title: string; heading?: string };
type Result = Record<string, unknown>;
type Call = [name: string, args: unknown];
/** One reply of a scripted model: words, or the words or calls it makes from the last result it was sent. */
type Turn = string | ((last: Result, req: CanonicalModelRequest) => string | Call | Call[] | { text: string; call: Call });

const search =
  (query: string): Turn =>
  () => [SEARCH_HELP, { query }];
/** Read the section a search offered under `heading`. */
const readHeaded =
  (heading: string): Turn =>
  (r) => {
    const row = (r.sections as Row[]).find((s) => s.heading === heading);
    if (!row) throw new Error(`No "${heading}" among ${JSON.stringify(r)}`);
    return [READ_HELP, { section: row.section }];
  };
/** Answer with what the section just read says: steps from the manual, not from the script. */
const retell: Turn = (r) => String(r.text);
/** The models there are: hosted, on this computer with the minimal prompt, and held to a grammar. */
const PROFILES: Record<string, Partial<ModelCapabilities>> = {
  native: {},
  'native, minimal prompt': { prompt: 'minimal', contextWindowTokens: 8192, maxOutputTokens: 2048 },
  constrained: { toolCalling: 'constrained-json', strictSchemas: true, contextWindowTokens: 8192, maxOutputTokens: 2048 }
};

/** A scripted model. A constrained one's calls go through the grammar its tools compile to and back. */
function scripted(turns: Turn[], caps: Partial<ModelCapabilities>) {
  const requests: CanonicalModelRequest[] = [];
  const constrained = caps.toolCalling === 'constrained-json';
  let ids = 0;
  const adapter: AgentModelAdapter = {
    capabilities: () => ({
      toolCalling: 'native',
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: false,
      contextWindowTokens: 32_000,
      maxOutputTokens: 4096,
      ...caps
    }),
    async *streamTurn(req): AsyncIterable<ModelEvent> {
      requests.push(structuredClone(req));
      const turn = turns.shift();
      if (turn === undefined) throw new Error('The script has ended.');
      const last = req.items.at(-1)!;
      const reply = typeof turn === 'string' ? turn : turn(last.kind === 'tool_result' ? (JSON.parse(last.content) as Result) : {}, req);
      if (typeof reply === 'string') {
        yield { type: 'text', delta: reply };
        yield { type: 'done', stopReason: 'end', text: reply, toolCalls: [] };
        return;
      }
      const { text, call: wanted } = Array.isArray(reply) ? { text: '', call: reply } : reply;
      const list = (Array.isArray(wanted[0]) ? wanted : [wanted]) as Call[];
      const toolCalls = list.map(([name, args]) => {
        const call = { id: `call-${++ids}`, name, arguments: JSON.stringify(args) };
        if (!constrained) return call;
        const envelope = { brief_status: 'Working', action: { tool: name, args } };
        expect(new Ajv2020({ strict: false }).validate(envelopeSchema(req.tools), envelope)).toBe(true);
        const parsed = parseEnvelope(JSON.stringify(envelope));
        if (!parsed.ok) throw new Error(parsed.problem);
        return { ...call, name: parsed.tool, arguments: parsed.args };
      });
      for (const call of toolCalls) yield { type: 'tool_call', call };
      yield { type: 'done', stopReason: 'tool_use', text, toolCalls };
    }
  };
  return { adapter, requests };
}

/** Welcome's conversation over `help`, with no theme installed and no catalogue: reading the designs fails the test. */
function welcome(
  help: HelpLibrary,
  turns: Turn[],
  o: { caps?: Partial<ModelCapabilities>; locale?: () => 'en' | 'ar'; inventory?: () => Promise<DesignInventory>; bundled?: boolean } = {}
) {
  const { adapter, requests } = scripted(turns, o.caps ?? {});
  const events: StartupChatEvent[] = [];
  const bundled = createBundledModel();
  let ready = true;
  const listeners = new Set<() => void>();
  if (o.bundled)
    bundled.attach({
      state: () => (ready ? 'ready' : 'warming'),
      model: () => 'siteorigin-local',
      open: () => (ready ? { adapter, model: 'siteorigin-local' } : null),
      onChange: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      }
    } satisfies BundledModelRuntime);
  const inventory = vi.fn(
    o.inventory ??
      (async () => {
        throw new Error('No designs are needed.');
      })
  );
  const chat = createStartupChat({
    bundled,
    aiOn: () => true,
    projectOpen: () => false,
    routing: async () => 'fixed',
    defaultRecipient: async () => ({ provider: 'openai', model: 'gpt-6.2-sol' }),
    routes: async () => ({ local: null, hosted: { provider: 'siteorigin', model: 'x' }, frontier: null }),
    offline: () => false,
    open: async (want) => ({ adapter, model: 'gpt-6.2-sol', provider: want.provider }),
    inventory,
    emit: (e) => events.push(structuredClone(e)),
    tools: startupHelpTools({ help, locale: o.locale ?? (() => 'en') })
  });
  const start = async (text: string) => {
    const sent = await chat.send({ text });
    if (!sent.ok) throw new Error(sent.error.message);
    return sent.runId;
  };
  const ended = (runId: string) =>
    vi.waitFor(() => {
      const last = events.find(
        (e) => 'runId' in e && e.runId === runId && (e.type === 'answer' || e.type === 'failed' || e.type === 'stopped')
      );
      if (!last) throw new Error('It has not ended.');
      return last;
    });
  /** Ask, and the answer as its event carried it: the same the conversation then holds. */
  const ask = async (text: string): Promise<StartupChatAssistantMessage> => {
    const last = await ended(await start(text));
    if (last.type !== 'answer') throw new Error(`It ended as ${JSON.stringify(last)}`);
    expect(chat.state().messages.at(-1)).toEqual(last.message);
    return last.message;
  };
  const lose = () => {
    ready = false;
    for (const cb of listeners) cb();
  };
  return { chat, events, requests, inventory, start, ended, ask, lose };
}

/** What the model was sent of the last tool result of a request. */
const lastResult = (req: CanonicalModelRequest) => {
  const item = req.items.at(-1);
  if (item?.kind !== 'tool_result') throw new Error('The request ends with no tool result.');
  return { item, result: JSON.parse(item.content) as Result };
};

describe('a question on Welcome about how to do something', () => {
  for (const [profile, caps] of Object.entries(PROFILES)) {
    it(`is answered from the new-project or existing-project steps it read, with ${profile} calls`, async () => {
      const help = manual();
      const w = welcome(
        help,
        [
          search('import wordpress new project'),
          readHeaded(NEW_HEADING),
          retell,
          search('import wordpress existing project'),
          readHeaded(EXISTING_HEADING),
          retell
        ],
        { caps }
      );
      const fresh = await w.ask('Hey, how do I import my old site from WordPress?');
      expect(fresh).toMatchObject({ helpSources: [{ ref: NEW }], recommendations: [] });
      expect(fresh.text).toContain('On Welcome, choose WordPress site… under Import');
      expect(fresh.text).toContain('Nothing is added until you confirm the review.');
      const read = lastResult(w.requests[2]);
      expect(read.result.text).toContain('choose WordPress site… under Import');
      // No project, so no revision, and no reference or editor destination for a model to repeat.
      expect(read.result).not.toHaveProperty('revision');
      expect(read.item.content).not.toMatch(/importing\.wordpress|destination|welcome\.wordpress/);

      const existing = await w.ask('And into a project I already have?');
      expect(existing).toMatchObject({ helpSources: [{ ref: EXISTING }], recommendations: [] });
      expect(existing.text).toContain('Import… from the command menu');
      expect(existing.text).not.toContain('On Welcome');
      // The first answer still cites its own section, and no design was looked at for either.
      expect(w.chat.state().messages.map((m) => (m.role === 'assistant' ? m.helpSources : null))).toEqual([
        null,
        [{ ref: NEW }],
        null,
        [{ ref: EXISTING }]
      ]);
      expect(w.inventory).not.toHaveBeenCalled();
      for (const r of w.requests) {
        expect(r.tools.map((t) => t.name)).toEqual(expect.arrayContaining([SEARCH_HELP, READ_HELP, 'search_designs', 'recommend_designs']));
        expect(r.maxOutputTokens).toBeGreaterThanOrEqual(MIN_OUTPUT_TOKENS);
        // The minimal prompt leaves out what the parameters say of themselves, and keeps what each tool does.
        const offered = r.tools.find((t) => t.name === READ_HELP)!;
        expect(/"description"/.test(JSON.stringify(offered.parameters))).toBe(caps.prompt !== 'minimal');
        expect(offered.description).not.toBe('');
      }
    });

    it(`cites nothing Help doesn’t cover, whatever the model writes, with ${profile} calls`, async () => {
      const w = welcome(
        manual(),
        [search('zxqvbnm'), `Help doesn’t cover that. See help:${NEW}, [the guide](https://example.com/help#new-project) or ${EXISTING}.`],
        { caps }
      );
      const answer = await w.ask('How do I move a site from Zxqvbnm?');
      const { result } = lastResult(w.requests[1]);
      expect(result).toMatchObject({ ok: true, sections: [] });
      expect(result.note).toContain('Never make up steps');
      expect(answer).not.toHaveProperty('helpSources');
      expect(answer.recommendations).toEqual([]);
    });
  }

  it('cites each section it read, and nothing else its words name', async () => {
    let found: Row[] = [];
    const read = (heading: string): Turn => {
      return () => [READ_HELP, { section: found.find((s) => s.heading === heading)!.section }];
    };
    const w = welcome(manual(), [
      search('import wordpress'),
      (r, req) => {
        found = r.sections as Row[];
        return (read(EXISTING_HEADING) as Exclude<Turn, string>)(r, req);
      },
      read(NEW_HEADING),
      read(EXISTING_HEADING),
      'Either way works. See help:importing.wordpress#pictures and https://example.com/help#file-types.'
    ]);
    expect((await w.ask('What are the ways to import from WordPress?')).helpSources).toEqual([{ ref: NEW }, { ref: EXISTING }]);
  });

  it('cites nothing for a search alone, or a section ID kept from the answer before', async () => {
    let kept = '';
    const w = welcome(manual(), [
      search('import wordpress'),
      (r) => {
        kept = (r.sections as Row[])[0].section;
        return [SEARCH_HELP, { query: 'saved versions' }];
      },
      'It may be in the manual.',
      () => [READ_HELP, { section: kept }],
      'I could not look that up.'
    ]);
    expect(await w.ask('How do I import a site?')).not.toHaveProperty('helpSources');
    expect(await w.ask('What does it say?')).not.toHaveProperty('helpSources');
    expect(lastResult(w.requests.at(-1)!).result).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
  });

  it('says Help is unavailable when it can’t be searched or read, and still answers', async () => {
    const broken = () => Promise.reject(new Error('EIO /Applications/Studio/help/content.json'));
    for (const help of [
      { ...manual(), search: broken },
      { ...manual(), read: broken }
    ]) {
      const w = welcome(help, [
        search('import wordpress'),
        ...(help.search === broken ? [] : [readHeaded(NEW_HEADING)]),
        'Help isn’t available now.'
      ]);
      expect(await w.ask('How do I import from WordPress?')).not.toHaveProperty('helpSources');
      const { item, result } = lastResult(w.requests.at(-1)!);
      expect(result).toMatchObject({ ok: false, error: { recoverable: false, message: expect.stringContaining('isn’t available') } });
      // Why, in words of its own: never the file's path.
      expect(item.content).not.toContain('/Applications');
      const steps = w.events.flatMap((e) => (e.type === 'tool' ? [`${e.step.name}:${e.step.status}`] : []));
      expect(steps.at(-1)).toBe(`${help.search === broken ? SEARCH_HELP : READ_HELP}:failed`);
    }
  });

  it('asks in the language the editor reads in when the run first looks, whatever it changes to after', async () => {
    const help = manual();
    let locale: 'en' | 'ar' = 'ar';
    const w = welcome(
      help,
      [
        search('import wordpress'),
        (r, req) => {
          locale = 'en';
          return (readHeaded(NEW_HEADING) as Exclude<Turn, string>)(r, req);
        },
        'الخطوات.',
        search('import wordpress'),
        'Steps.'
      ],
      { locale: () => locale }
    );
    await w.ask('كيف أستورد موقعي؟');
    expect(help.search).toHaveBeenLastCalledWith({ text: 'import wordpress', locale: 'ar' }, expect.anything());
    expect(help.read).toHaveBeenLastCalledWith(NEW, 'ar');
    await w.ask('And in English?');
    expect(help.search).toHaveBeenLastCalledWith({ text: 'import wordpress', locale: 'en' }, expect.anything());
  });

  it('ends as it does for designs once the model keeps searching: refused calls, then a limit failure with no source', async () => {
    const queries = Array.from({ length: MAX_TOOL_CALLS + 1 }, (_, i): [string, unknown] => [SEARCH_HELP, { query: `wordpress ${i}` }]);
    const help = manual();
    const w = welcome(help, [() => queries, () => queries[0], () => queries[0], () => queries[0], () => queries[0], () => queries[0]]);
    const last = await w.ended(await w.start('How do I import from WordPress?'));
    expect(last).toMatchObject({ type: 'failed', error: { code: 'limit', message: expect.not.stringContaining('describing the site') } });
    expect(help.search).toHaveBeenCalledTimes(HELP_RUN_SEARCHES);
    expect(w.requests[1].tools).toEqual([]);
    expect(w.chat.state().messages).toEqual([]);
  });
});

describe('a question that asks for a design as well', () => {
  const inventory = async () =>
    designInventory(
      {
        state: 'unavailable',
        reason: 'None.',
        index: null,
        themes: [],
        revoked: [],
        featured: [],
        canCheck: true
      } as unknown as ThemeCatalogueView,
      [getTheme('foundation')]
    );
  const recommend: Turn = () => [
    'recommend_designs',
    { designs: [{ themeId: 'foundation', kitId: 'business', rationale: 'Clear service pages.' }], fewer: 'Only Business fits.' }
  ];

  it('is answered with both, each checked', async () => {
    const w = welcome(manual(), [search('import wordpress'), readHeaded(NEW_HEADING), recommend, 'Start with Business.'], { inventory });
    const answer = await w.ask('How do I bring my WordPress site, and which design suits a plumber?');
    expect(answer.helpSources).toEqual([{ ref: NEW }]);
    expect(answer.recommendations.map((d) => d.kitId)).toEqual(['business']);
  });

  it('keeps the designs when the model never finishes, citing only what it read before the last it said', async () => {
    const again = search('import wordpress');
    for (const [retold, sources] of [
      [false, undefined],
      [true, [{ ref: NEW }]]
    ] as const) {
      const help = manual();
      const next: Turn = retold ? (r) => ({ text: String(r.text), call: [SEARCH_HELP, { query: 'import wordpress' }] }) : again;
      // The last read comes back after the last words, so neither run cites it.
      const w = welcome(help, [recommend, again, readHeaded(NEW_HEADING), next, readHeaded(EXISTING_HEADING), again], { inventory });
      const answer = await w.ask('How do I bring my WordPress site, and which design suits a plumber?');
      expect(help.read.mock.calls.map(([ref]) => ref)).toEqual([NEW, EXISTING]);
      expect(answer.recommendations.map((d) => d.kitId)).toEqual(['business']);
      expect(answer.text.includes('On Welcome')).toBe(retold);
      expect(answer.helpSources).toEqual(sources);
    }
  });
});

describe('a run that ends while Help is being read', () => {
  /** Help whose first read answers only once `release` is called. */
  function slow() {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const help = manual();
    const read = help.read.getMockImplementation()!;
    help.read.mockImplementationOnce(async (ref, locale): Promise<HelpReadResult> => {
      await gate;
      return read(ref, locale);
    });
    return { help, release };
  }
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const reading = (w: ReturnType<typeof welcome>) =>
    vi.waitFor(() => expect(w.chat.state().active?.tools.at(-1)).toMatchObject({ name: READ_HELP, status: 'running' }));

  it('is not heard of again after a reset, and the next run can’t read or cite what it was offered', async () => {
    const { help, release } = slow();
    let offered = '';
    const w = welcome(help, [
      search('import wordpress'),
      (r, req) => {
        const call = (readHeaded(NEW_HEADING) as Exclude<Turn, string>)(r, req) as [string, { section: string }];
        offered = call[1].section;
        return call;
      },
      // The next run's: it tries the section the last one was offered, then looks for itself.
      () => [READ_HELP, { section: offered }],
      (r) => {
        expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
        release();
        return [SEARCH_HELP, { query: 'import wordpress existing project' }];
      },
      readHeaded(EXISTING_HEADING),
      'Open the project first.'
    ]);
    const first = await w.start('How do I import from WordPress?');
    await reading(w);
    w.chat.reset();
    const heard = w.events.length;
    const answer = await w.ask('How do I import into my project?');
    await settle();
    expect(w.events.slice(heard).filter((e) => 'runId' in e && e.runId === first)).toEqual([]);
    expect(answer.helpSources).toEqual([{ ref: EXISTING }]);
    expect(w.chat.state().messages).toHaveLength(2);
  });

  it('leaves no answer or source when a project opens, AI features go off or its model goes', async () => {
    for (const how of ['project-open', 'ai-off', 'model'] as const) {
      const { help, release } = slow();
      const w = welcome(help, [search('import wordpress'), readHeaded(NEW_HEADING), 'Too late.'], { bundled: how === 'model' });
      const runId = await w.start('How do I import from WordPress?');
      await reading(w);
      if (how === 'model') w.lose();
      else w.chat.stop(undefined, how);
      const last = await w.ended(runId);
      expect(last).toMatchObject(how === 'model' ? { type: 'failed', error: { code: 'unavailable' } } : { type: 'stopped', reason: how });
      const heard = w.events.length;
      release();
      await settle();
      expect(w.events).toHaveLength(heard);
      expect(w.requests).toHaveLength(2);
      expect(w.chat.state()).toMatchObject({ messages: [], active: null });
    }
  });
});

describe('the instructions a question is answered by', () => {
  it('send it to the manual alone, and ask for no brief, search or recommendation', () => {
    const [, projects, how, design] = STARTUP_SYSTEM_PROMPT.split('\n');
    for (const name of [SEARCH_HELP, READ_HELP]) expect(how).toContain(name);
    expect(how).toMatch(/Unless they ask for a design too, stop there: ask nothing about the site, and search or recommend no designs/);
    expect(how).toMatch(/never say you imported or changed anything/);
    // A project to get back to is found on Welcome's list, never looked for in Help (#6720).
    expect(projects).toMatch(/^To open a project they already have/);
    expect(projects).toMatch(/Never look in Help for this/);
    expect(how).toMatch(/new project, unless they ask about a project they already have/);
    expect(how).toMatch(/never make up steps/);
    expect(design).toMatch(/^To choose a design/);
  });
});
