/**
 * Studio Help in the project chat (#5810): asked how to do something in the app, in Ask or as a question typed in Edit,
 * the assistant searches the installed manual, reads the section that fits and answers from it, and its answer carries
 * that section's reference. It still knows the open project (read_builder_help's topics), opens nothing, changes
 * nothing, and never looks in Help for a request that doesn't ask. Every model here is scripted: nothing is sent anywhere.
 */
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it, vi } from 'vitest';
import { envelopeSchema, parseEnvelope } from '@agent/constrained';
import { inlineBuilderHelp } from '@agent/builder-help';
import { READ_HELP, SEARCH_HELP, type HelpLibrary } from '@agent/help-tools';
import { HELP_DOCS, HELP_REPEAT_NUDGE, REPEATED_HELP_READ } from '@agent/orchestrator-prompts';
import { asksForInstructions, asksHowTo, asksToImportPosts } from '@agent/editor-nav';
import { MUTATING_TOOLS } from '@agent/tools';
import type { CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import { siteTheme } from '@catalogue/index';
import type { AiEvent } from '@shared/api';
import { compileHelp } from '@shared/help-docs/bundle';
import { readHelpCorpus } from '@shared/help-docs/corpus';
import { readHelpSection } from '@shared/help-docs/reader';
import { searchHelp } from '@shared/help-docs/search';
import type { HelpSearchHit } from '@shared/help-docs/types';
import type { EditorLocale } from '@shared/i18n/locales';
import { call, finish, setup, useTempDirs, type Turn } from './helpers/agent-harness';
// The articles the app ships, so what the assistant answers from is what an author can read.
import WORDPRESS from '../../documentation/en/importing/wordpress.md?raw';
import VERSIONS from '../../documentation/en/history/versions.md?raw';

useTempDirs();

const EXISTING = 'importing.wordpress#existing-project';
const EXISTING_HEADING = 'Import into this project';
const QUESTION = 'Hey, how do I import my old site from WordPress?';

const corpus = readHelpCorpus([
  { path: 'en/importing/wordpress.md', source: WORDPRESS },
  { path: 'en/history/versions.md', source: VERSIONS }
]);
if (corpus.problems.length) throw new Error(`The articles have problems: ${JSON.stringify(corpus.problems)}`);
const HELP = compileHelp(corpus);

/**
 * The installed manual as the main process binds it, with the section for an open project moved to the end of every
 * search it is found by, so the model has to pick it from further down than first.
 */
const found = (query: Parameters<HelpLibrary['search']>[0]): HelpSearchHit[] => {
  const hits = searchHelp(HELP, query);
  return [...hits.filter((h) => h.ref !== EXISTING), ...hits.filter((h) => h.ref === EXISTING)];
};
function manual(overrides: Partial<HelpLibrary> = {}) {
  const library = {
    search: vi.fn(async (query: Parameters<HelpLibrary['search']>[0]) => found(query)),
    read: vi.fn(async (ref: string, locale: EditorLocale) => readHelpSection(HELP.content, ref, locale)),
    ...overrides
  } satisfies HelpLibrary;
  const locale = vi.fn((): EditorLocale => 'en');
  return { library, locale, help: { library, locale } };
}

type Row = { section: string; title: string; heading?: string };
type Result = Record<string, unknown>;

/** The result the model was last sent. */
const last = (req: CanonicalModelRequest): Result => {
  const item = req.items.at(-1);
  return item?.kind === 'tool_result' ? (JSON.parse(item.content) as Result) : {};
};
const names = (req: CanonicalModelRequest) => req.tools.map((t) => t.name);
/** The tools of a request that change the site. */
const writes = (req: CanonicalModelRequest) => names(req).filter((n) => MUTATING_TOOLS.has(n as never));
const openings = (events: AiEvent[]) => events.filter((e) => e.kind === 'open-editor' || e.kind === 'open-page');

/** The models there are: hosted, Studio's own on this computer, a connected one given every tool, and one held to a grammar. */
const PROFILES = {
  hosted: { toolSelection: 'progressive', contextWindowTokens: 400_000 },
  'on this computer': { toolCalling: 'native', toolSelection: 'compact', prompt: 'minimal', contextWindowTokens: 262_144 },
  'connected, every tool': {},
  'connected, grammar': {
    toolCalling: 'constrained-json',
    strictSchemas: true,
    parallelToolCalls: false,
    toolSelection: 'progressive',
    contextWindowTokens: 8192,
    maxOutputTokens: 2048
  }
} satisfies Record<string, Partial<ModelCapabilities>>;
type Profile = keyof typeof PROFILES;

let ids = 0;
/** One call, which a grammar-held model makes through the envelope its tools compile to and back. */
function act(req: CanonicalModelRequest, name: string, args: unknown, profile: Profile): ModelEvent[] {
  const id = `c${++ids}`;
  if (PROFILES[profile] !== PROFILES['connected, grammar']) return [call(id, name, args)];
  const envelope = { brief_status: 'Working', action: { tool: name, args } };
  expect(new Ajv2020({ strict: false }).validate(envelopeSchema(req.tools), envelope), JSON.stringify(envelope)).toBe(true);
  const parsed = parseEnvelope(JSON.stringify(envelope));
  if (!parsed.ok) throw new Error(parsed.problem);
  return [call(id, parsed.tool, parsed.args)];
}

const search =
  (profile: Profile, query = 'import wordpress'): Turn =>
  (req) =>
    act(req, SEARCH_HELP, { query }, profile);
/** Read the section the last search offered under `heading`, which it never offered first. */
const readHeaded =
  (profile: Profile, heading = EXISTING_HEADING): Turn =>
  (req) => {
    const rows = last(req).sections as Row[];
    const at = rows.findIndex((s) => s.heading === heading);
    expect(at, JSON.stringify(rows)).toBeGreaterThan(0);
    return act(req, READ_HELP, { section: rows[at].section }, profile);
  };
/** Answer with what the section just read says: steps from the manual, not from the script. */
const retell: Turn = (req) => finish(String(last(req).text));

describe('Studio Help in the project chat (#5810)', () => {
  it.each(Object.keys(PROFILES) as Profile[])(
    'answers a how-to question in Ask from the section it read, citing only that (%s)',
    async (profile) => {
      const { help, library, locale } = manual();
      const env = await setup([search(profile), readHeaded(profile), retell], { capabilities: PROFILES[profile], help });
      const revision = env.session.revision;
      const { result } = await env.run(QUESTION, { mode: 'ask' });
      const [first, found, read] = env.adapter.requests;

      // Both tools from the first step, with the project's topics beside the manual's sections.
      expect(names(first)).toEqual(expect.arrayContaining([SEARCH_HELP, READ_HELP]));
      const readArgs = first.tools.find((t) => t.name === READ_HELP)!.parameters.properties as Record<string, { enum?: string[] }>;
      expect(Object.keys(readArgs).sort()).toEqual(['part', 'section', 'topic']);
      expect(readArgs.topic.enum).toHaveLength(18);
      // The instructions name the tools, never the manual's articles or the topics' answers.
      expect(first.system).toContain(SEARCH_HELP);
      expect(first.system).not.toContain(EXISTING_HEADING);
      expect(first.system).not.toContain(inlineBuilderHelp(env.session.state, true));
      expect(first.system).not.toContain(inlineBuilderHelp(env.session.state, false));
      // The section read is the manual's own text, in the editor's language.
      expect(last(found).sections).toBeDefined();
      expect(last(read).heading).toBe(EXISTING_HEADING);
      expect(library.read).toHaveBeenCalledWith(EXISTING, 'en');
      expect(library.search).toHaveBeenCalledWith({ text: 'import wordpress', locale: 'en' }, expect.anything());
      expect(locale).toHaveBeenCalledTimes(1);

      expect(result).toMatchObject({ status: 'no-changes', ask: true, helpSources: [{ ref: EXISTING }] });
      expect(env.orch.conversation!.messages.at(-1)?.result?.helpSources).toEqual([{ ref: EXISTING }]);
      expect(env.orch.conversation!.messages.at(-1)?.text).toBe(String(last(read).text));
      // A step only the manual's section for an open project gives.
      expect(env.orch.conversation!.messages.at(-1)?.text).toContain('Choose a file');
      // Nothing opened, chosen or changed.
      expect(openings(env.events)).toEqual([]);
      expect(env.session.revision).toBe(revision);
    }
  );

  it.each(['hosted', 'on this computer', 'connected, every tool'] as Profile[])(
    'answers the same question typed in Edit from Help, beside its edit tools, opening and changing nothing (%s)',
    async (profile) => {
      const { help } = manual();
      const env = await setup([search(profile), readHeaded(profile), retell], { capabilities: PROFILES[profile], help });
      const revision = env.session.revision;
      const { result } = await env.run(QUESTION);
      const [first] = env.adapter.requests;
      expect(names(first)).toEqual(expect.arrayContaining([SEARCH_HELP, READ_HELP]));
      // An edit keeps the tools it has: Help is beside them, and asking how is not asking for the change.
      expect(writes(first).length).toBeGreaterThan(0);
      expect(first.system).toContain('Asking how is not asking you to do it');
      // develop's how-to gate (#5776) still keeps Import and the editor's views closed.
      expect(names(first)).not.toContain('open_in_editor');
      expect(names(first)).not.toContain('open_page');
      expect(result?.ask).toBeUndefined();
      expect(result?.status).toBe('no-changes');
      expect(result?.helpSources).toEqual([{ ref: EXISTING }]);
      expect(openings(env.events)).toEqual([]);
      expect(env.session.revision).toBe(revision);
    }
  );

  it('offers Help beside an edit that also asks how to do something, which keeps its tools and develop’s gates', async () => {
    const { help, library } = manual();
    const env = await setup(
      [
        () => finish('Import is in the command menu.'),
        () => [call('v', 'open_in_editor', { view: 'site_settings' })],
        () => finish('Site settings is open.')
      ],
      { capabilities: PROFILES.hosted, help }
    );
    await env.run('How do I import my posts? Also change the heading to Welcome.');
    const [first] = env.adapter.requests;
    expect(writes(first).length).toBeGreaterThan(0);
    expect(names(first)).toContain(SEARCH_HELP);
    // develop's how-to gate keeps Import closed for it, as before.
    expect(names(first)).not.toContain('open_in_editor');
    expect(JSON.stringify(first.tools)).not.toContain('"import_posts"');
    // A Chinese or Arabic question with a command after it keeps develop's gates: the view it asks for opens.
    await env.run('كيف أضيف صفحة؟ Open Site settings.');
    const second = env.adapter.requests[1];
    expect(names(second)).toEqual(expect.arrayContaining(['open_in_editor', SEARCH_HELP]));
    expect(writes(second).length).toBeGreaterThan(0);
    const opened = env.events.filter((e) => e.kind === 'open-editor');
    expect(opened.map((e) => e.opening)).toEqual([{ kind: 'view', view: 'site_settings' }]);
    expect(opened[0].conversationId).toBe(env.orch.conversation!.id);
    expect(library.search).not.toHaveBeenCalled();
  });

  it('offers Help to other how-to questions typed in Edit, in Chinese and Arabic too, beside their edit tools', async () => {
    for (const question of [
      'How does importing WordPress posts work?',
      '请问怎么 import my WordPress posts？',
      '請問我該去哪裡 open the About page？',
      'وكيف أعمل import WordPress posts؟',
      'كَيْـفَ أعمل import WordPress posts؟'
    ]) {
      const { help } = manual();
      const env = await setup([() => finish('Search Help for the steps.')], { capabilities: PROFILES.hosted, help });
      const revision = env.session.revision;
      await env.run(question);
      const [first] = env.adapter.requests;
      expect(names(first), question).toEqual(expect.arrayContaining([SEARCH_HELP, READ_HELP]));
      expect(writes(first).length, question).toBeGreaterThan(0);
      expect(first.system, question).toContain('Asking how is not asking you to do it');
      expect(env.session.revision, question).toBe(revision);
    }
  });

  it('runs a Help read repeated in Edit once, and sends the edit on with what is left', async () => {
    const { help, library } = manual();
    let again: unknown;
    const env = await setup(
      [
        search('hosted'),
        (req) => {
          const rows = last(req).sections as Row[];
          again = { section: rows.find((r) => r.heading === EXISTING_HEADING)!.section };
          return [call('r1', READ_HELP, again)];
        },
        () => [call('r2', READ_HELP, again)],
        () => [call('r3', READ_HELP, again)],
        () => finish('Choose Import… from the command menu.')
      ],
      { capabilities: PROFILES.hosted, help }
    );
    const { result } = await env.run(QUESTION);
    // Read once: the same read again is not run, and the run is told to go on with what is left, not to stop at an answer.
    expect(library.read).toHaveBeenCalledTimes(1);
    expect(last(env.adapter.requests[2])).toMatchObject({ ok: true, heading: EXISTING_HEADING });
    expect(last(env.adapter.requests[3])).toMatchObject({ ok: false, error: { message: REPEATED_HELP_READ } });
    expect(JSON.stringify(last(env.adapter.requests[3]))).toContain('whatever is left of the request');
    expect(JSON.stringify(last(env.adapter.requests[3]))).not.toContain('Answer the author now');
    expect(JSON.stringify(env.adapter.requests.at(-1)!.items)).toContain(HELP_REPEAT_NUDGE);
    expect(result?.status).toBe('no-changes');
  });

  it('never looks in Help for a routine edit, nor for a question that needs none', async () => {
    for (const profile of ['hosted', 'connected, every tool'] as Profile[]) {
      const { help, library, locale } = manual();
      const env = await setup([() => finish('Done.'), () => finish('It says Welcome.')], { capabilities: PROFILES[profile], help });
      await env.run('Change the hero heading to Welcome');
      expect(names(env.adapter.requests[0]), profile).not.toContain(SEARCH_HELP);
      expect(names(env.adapter.requests[0]), profile).not.toContain(READ_HELP);
      expect(env.adapter.requests[0].system, profile).not.toContain(HELP_DOCS);
      // A question is offered Help, and loads nothing until it asks.
      await env.run('What does the hero say?', { mode: 'ask' });
      expect(names(env.adapter.requests[1]), profile).toContain(SEARCH_HELP);
      expect(library.search, profile).not.toHaveBeenCalled();
      expect(library.read, profile).not.toHaveBeenCalled();
      expect(locale, profile).not.toHaveBeenCalled();
    }
  });

  it('still opens Import when asked to, with Help there', async () => {
    const { help, library } = manual();
    const env = await setup([() => [call('x', 'open_in_editor', { view: 'import' })], () => finish('Import is open.')], {
      capabilities: PROFILES.hosted,
      help
    });
    const revision = env.session.revision;
    await env.run('Open Import');
    expect(names(env.adapter.requests[0])).not.toContain(SEARCH_HELP);
    expect(last(env.adapter.requests[1])).toMatchObject({ ok: true });
    expect(env.events.filter((e) => e.kind === 'open-editor').map((e) => e.opening)).toEqual([{ kind: 'import' }]);
    expect(library.search).not.toHaveBeenCalled();
    expect(env.session.revision).toBe(revision);
  });

  it('cites nothing for a question Help does not cover, a search alone, or a project topic', async () => {
    // Nothing found: the model is told to say so, and does.
    const none = manual({ search: vi.fn(async () => []) });
    const unsupported = await setup(
      [() => [call('s', SEARCH_HELP, { query: 'tax returns' })], (req) => finish(`Help doesn’t cover that. ${String(last(req).note)}`)],
      { capabilities: PROFILES.hosted, help: none.help }
    );
    const { result: noHelp } = await unsupported.run('How do I file my tax returns in Studio?', { mode: 'ask' });
    expect(last(unsupported.adapter.requests[1])).toMatchObject({ ok: true, sections: [] });
    expect(String(last(unsupported.adapter.requests[1]).note)).toMatch(/topic of read_builder_help|what you know of this project/);
    expect(noHelp?.status).toBe('no-changes');
    expect(noHelp?.helpSources).toBeUndefined();

    // Rows offered but none read, and a reference the model wrote itself.
    const { help } = manual();
    const guessed = await setup([search('hosted'), () => finish(`See help:${EXISTING} for the steps.`)], {
      capabilities: PROFILES.hosted,
      help
    });
    const { result: unread } = await guessed.run(QUESTION, { mode: 'ask' });
    expect(last(guessed.adapter.requests[1])).toMatchObject({ ok: true });
    expect((last(guessed.adapter.requests[1]).sections as Row[]).length).toBeGreaterThan(0);
    expect(guessed.orch.conversation!.messages.at(-1)?.text).toContain(EXISTING);
    expect(unread?.status).toBe('no-changes');
    expect(unread?.helpSources).toBeUndefined();

    // How this project is set up comes from the project, which the manual knows nothing of: the theme it uses.
    const topic = await setup([() => [call('t', READ_HELP, { topic: 'themes_and_styles' })], (req) => finish(String(last(req).answer))], {
      capabilities: PROFILES['on this computer'],
      help: manual().help
    });
    const { result: own } = await topic.run('Which theme does this site use, and how do I change it?', { mode: 'ask' });
    const answer = String(last(topic.adapter.requests[1]).answer);
    expect(answer).toContain(siteTheme(topic.session.state).name);
    expect(JSON.stringify(HELP.content)).not.toContain(siteTheme(topic.session.state).name);
    expect(topic.orch.conversation!.messages.at(-1)?.text).toContain(siteTheme(topic.session.state).name);
    expect(own?.status).toBe('no-changes');
    expect(own?.helpSources).toBeUndefined();
  });

  it('cites nothing once the run is stopped, even after a read that came back', async () => {
    let stop = () => {};
    const { help } = manual();
    const env = await setup(
      [
        search('hosted'),
        readHeaded('hosted'),
        (req) => {
          stop();
          return retell(req);
        }
      ],
      { capabilities: PROFILES.hosted, help }
    );
    stop = () => env.orch.stop();
    const { result } = await env.run(QUESTION, { mode: 'ask' });
    expect(result?.status).toBe('cancelled');
    expect(result?.helpSources).toBeUndefined();
  });

  it('cites nothing when stopped while a section is being read', async () => {
    let stop = () => {};
    const { help } = manual({
      read: vi.fn(async (ref: string, locale: EditorLocale) => {
        stop();
        return readHelpSection(HELP.content, ref, locale);
      })
    });
    const env = await setup([search('hosted'), readHeaded('hosted'), retell], { capabilities: PROFILES.hosted, help });
    stop = () => env.orch.stop();
    const { result } = await env.run(QUESTION, { mode: 'ask' });
    expect(result?.status).toBe('cancelled');
    expect(result?.helpSources).toBeUndefined();
  });

  it('lets a busy search be sent again as it was, and reads only what this request was offered', async () => {
    let busy = true;
    const read = vi.fn(async (ref: string, locale: EditorLocale) => readHelpSection(HELP.content, ref, locale));
    const { help } = manual({
      read,
      search: vi.fn(async (query) => {
        if (!busy) return found(query);
        busy = false;
        throw Object.assign(new Error('queue full'), { code: 'queue-full' });
      })
    });
    let offered = '';
    const env = await setup(
      [
        search('hosted'),
        search('hosted'),
        (req) => {
          offered = (last(req).sections as Row[]).find((s) => s.heading === EXISTING_HEADING)!.section;
          return readHeaded('hosted')(req);
        },
        retell,
        // The next request reads by the section the last one was offered.
        () => [call('stale', READ_HELP, { section: offered })],
        () => finish('Ask again and I will look it up.')
      ],
      { capabilities: PROFILES.hosted, help }
    );
    const { result } = await env.run(QUESTION, { mode: 'ask' });
    expect(last(env.adapter.requests[1])).toMatchObject({ ok: false, error: { code: 'BUSY' } });
    expect((last(env.adapter.requests[2]).sections as Row[]).length).toBeGreaterThan(1);
    expect(result?.helpSources).toEqual([{ ref: EXISTING }]);

    const reads = read.mock.calls.length;
    const { result: later } = await env.run('And how do I do it again later?', { mode: 'ask' });
    expect(names(env.adapter.requests[4])).toContain(READ_HELP);
    expect(last(env.adapter.requests[5])).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/no search in this request offered that ID/) }
    });
    expect(read.mock.calls.length).toBe(reads);
    expect(later?.helpSources).toBeUndefined();
  });

  it('cites what an answer kept through the label check was read for, and nothing once that check is stopped', async () => {
    const PATH = 'Open Site settings → Site details → Favicon.';
    for (const stopped of [false, true]) {
      let stop = () => {};
      let rows: Row[] = [];
      const { help } = manual();
      const env = await setup(
        [
          search('hosted'),
          (req) => {
            rows = last(req).sections as Row[];
            return readHeaded('hosted')(req);
          },
          // An answer that points through the editor without locating anything is sent back once to find its labels.
          () => finish(PATH),
          // During the check another section is read, and nothing is located: the answer from before it stands.
          () => {
            if (stopped) stop();
            return [call('other', READ_HELP, { section: rows.find((r) => r.heading !== EXISTING_HEADING)!.section })];
          },
          () => finish(PATH)
        ],
        { capabilities: PROFILES.hosted, help }
      );
      stop = () => env.orch.stop();
      const { result } = await env.run(QUESTION, { mode: 'ask' });
      expect(env.orch.conversation!.messages.at(-1)?.text, `stopped: ${stopped}`).toBe(PATH);
      if (stopped) {
        expect(result?.status).toBe('cancelled');
        expect(result?.helpSources).toBeUndefined();
      } else {
        expect(env.adapter.requests).toHaveLength(5);
        expect(last(env.adapter.requests[4])).toMatchObject({ ok: true });
        expect(result?.status).toBe('no-changes');
        expect(result?.helpSources).toEqual([{ ref: EXISTING }]);
      }
    }
  });

  it('knows a request that asks how to do something in any of the editor’s languages, and gates nothing new with it', () => {
    for (const question of [
      QUESTION,
      'How does importing WordPress posts work?',
      'How does Studio import WordPress posts?',
      'Could you please tell me how to import my posts?',
      '怎么让所有页面都使用同一个页眉？',
      '请告诉我怎么 import my WordPress posts？',
      '請問我該去哪裡 open the About page？',
      '你好，请问怎么添加页面？',
      'وكيف أعمل import WordPress posts؟',
      'كَيْـفَ أعمل import WordPress posts؟',
      'مرحباً، اين أجد الإعدادات؟'
    ])
      expect(asksForInstructions(question), question).toBe(true);
    for (const request of [
      '怎么又卡住了，先 open Import.',
      '怎么改都行，先 open Import.',
      'Open Import',
      'Change the hero heading to Welcome',
      'افتح الاستيراد'
    ])
      expect(asksForInstructions(request), request).toBe(false);
    // The gates are develop's: only its English how-to question closes navigation and Import.
    for (const request of [
      'How does the blog work? Open Site settings.',
      '请问怎么添加页面？ Open Site settings.',
      'كيف أضيف صفحة؟ Open Site settings.'
    ])
      expect(asksHowTo(request), request).toBe(false);
    expect(asksToImportPosts('怎么又卡住了，先 open Import.')).toBe(true);
  });
});
