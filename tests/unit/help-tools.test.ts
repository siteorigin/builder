/**
 * Studio Help for an assistant (#5806, src/agent/help-tools.ts): a run searches the manual, reads a section one of its
 * searches offered, and cites only what it read. Help here is a fake, and no model is asked. Welcome's conversation that
 * uses the tools is in startup-help-tools.test.ts.
 */
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { BUILDER_TOPICS, builderHelp, builderHelpTopics } from '@agent/builder-help';
import { estimateRequestTokens, MIN_OUTPUT_TOKENS } from '@agent/budget';
import { envelopeSchema, finishHint, parseEnvelope } from '@agent/constrained';
import {
  citeHelp,
  createHelpLookup,
  HELP_READ_TOKENS,
  HELP_RUN_SEARCHES,
  HELP_SEARCH_TOKENS,
  helpCost,
  helpToolDefinitions,
  READ_HELP,
  SEARCH_HELP,
  type HelpLibrary,
  type HelpTopics
} from '@agent/help-tools';
import { serializeResult, stamp, type ToolOutcome } from '@agent/result';
import type { CanonicalItem } from '@agent/types';
import {
  HELP_REF_MAX,
  HELP_SOURCE_REF_MAX,
  HELP_SOURCES_MAX,
  helpSource,
  parseHelpRef,
  storedHelpSources,
  type HelpSource
} from '@shared/help-docs/ref';
import { readHelpSection } from '@shared/help-docs/reader';
import { searchHelp } from '@shared/help-docs/search';
import type { HelpReadResult, HelpSearchHit } from '@shared/help-docs/types';
import { HelpServiceError } from '../../src/main/help/service';
import { HELP_BUNDLE } from './helpers/help-bundle';

const EXISTING = 'importing.wordpress#existing-project';

const NEW = 'importing.wordpress#new-project';

/** Help as the service gives it, over the test articles. */
const manual = () =>
  ({
    search: vi.fn(async (query) => searchHelp(HELP_BUNDLE, query)),
    read: vi.fn(async (ref, locale) => readHelpSection(HELP_BUNDLE.content, ref, locale))
  }) satisfies HelpLibrary;

interface Page {
  title?: string;
  heading?: string;
  excerpt?: string;
  text?: string;
}

/** Help with these sections, all found by every search, in this order. */
function library(pages: Page[]) {
  const ref = (i: number) => `guide.page#part-${i + 1}`;
  const summary = (p: Page, i: number) => ({
    ref: ref(i),
    article: 'guide.page',
    anchor: `part-${i + 1}`,
    articleTitle: p.title ?? 'A guide',
    heading: p.heading ?? `Part ${i + 1}`,
    locale: 'en' as const
  });
  return {
    search: vi.fn(async (): Promise<HelpSearchHit[]> =>
      pages.map((p, i) => ({ ...summary(p, i), rank: i + 1, score: 1, excerpt: p.excerpt ?? 'Words.' }))
    ),
    read: vi.fn(async (wanted: string): Promise<HelpReadResult> => {
      const i = pages.findIndex((_, n) => ref(n) === wanted);
      if (i < 0) return { status: 'unavailable', ref: wanted, reason: 'unknown' };
      const text = pages[i].text ?? `What part ${i + 1} says.`;
      return { status: 'ok', section: { ...summary(pages[i], i), markdown: text, text, destinations: [] } };
    })
  } satisfies HelpLibrary;
}
const ten = () => library(Array.from({ length: 10 }, () => ({})));

function lookupOf(help: HelpLibrary, o: { topics?: HelpTopics; signal?: AbortSignal; locale?: 'en' | 'ar' } = {}) {
  const lookup = createHelpLookup({
    help,
    locale: o.locale ?? 'en',
    signal: o.signal ?? new AbortController().signal,
    ...(o.topics ? { topics: o.topics } : {})
  });
  return {
    search: (query: string) => lookup.run(SEARCH_HELP, JSON.stringify({ query })),
    read: (args: unknown) => lookup.run(READ_HELP, JSON.stringify(args)),
    lookup
  };
}

type Row = { section: string; title: string; heading?: string; excerpt?: string };
const rows = (o: ToolOutcome) => (o.content as { sections: Row[] }).sections;
const failure = (o: ToolOutcome) => {
  if (o.ok) throw new Error('It worked.');
  return o.content.error;
};
const sourceOf = (o: ToolOutcome) => (o as { helpSource?: HelpSource }).helpSource;
/** What a model is sent of it, with the revision an editor's result has. */
const wire = (o: ToolOutcome) => serializeResult(stamp(o, 123456).content);

const state = createStarterState('business', 'Test', false);
const TOPICS = builderHelpTopics(() => state);

describe('searching and reading Help', () => {
  it('reads the tenth section offered, and gives a search no source', async () => {
    const help = ten();
    const { search, read } = lookupOf(help);
    const found = await search('guide');
    expect(sourceOf(found)).toBeUndefined();
    expect(rows(found)).toHaveLength(10);
    const tenth = await read({ section: rows(found)[9].section });
    expect(tenth).toEqual({
      ok: true,
      content: { section: rows(found)[9].section, title: 'A guide', heading: 'Part 10', text: 'What part 10 says.' },
      helpSource: { ref: 'guide.page#part-10' }
    });
  });

  it('asks in the host’s language and shows no reference, link or editor destination', async () => {
    const help = manual();
    const { search, read } = lookupOf(help, { locale: 'ar' });
    const found = await search('import wordpress');
    expect(help.search).toHaveBeenCalledWith({ text: 'import wordpress', locale: 'ar' }, expect.anything());
    const results = [found];
    const sources: (HelpSource | undefined)[] = [];
    for (const row of rows(found)) {
      const section = await read({ section: row.section });
      results.push(section);
      sources.push(sourceOf(section));
    }
    // Two sections of one article are two sources.
    expect(sources).toEqual(expect.arrayContaining([{ ref: NEW }, { ref: EXISTING }]));
    expect(help.read.mock.calls.every(([, locale]) => locale === 'ar')).toBe(true);
    expect(JSON.stringify(results.map((r) => r.content))).not.toMatch(
      /help:|https?:|#existing-project|import\.wordpress|welcome\.wordpress/
    );
    expect(JSON.stringify(results.map((r) => r.content))).toContain('يضيف الاستيراد');
  });

  it('keeps a section’s ID through the run’s later searches, and every section offered readable', async () => {
    const { search, read } = lookupOf(manual());
    const first = rows(await search('import into this project'));
    const second = rows(await search('wordpress export file'));
    const third = rows(await search('undo a change'));
    const named = (list: Row[]) => new Map(list.map((r) => [`${r.title}/${r.heading}`, r.section]));
    const shared = [...named(first)].filter(([k]) => named(second).has(k));
    expect(shared.length).toBeGreaterThan(0);
    for (const [k, id] of shared) expect(named(second).get(k)).toBe(id);
    expect(new Set([...first, ...second, ...third].map((r) => r.section)).size).toBe(
      new Set([...first, ...second, ...third].map((r) => `${r.title}/${r.heading}`)).size
    );
    for (const row of [...first, ...second, ...third])
      expect((await read({ section: row.section })).content).toMatchObject({
        title: row.title,
        ...(row.heading ? { heading: row.heading } : {})
      });
  });

  it('offers each section once, and ten at most', async () => {
    const help = library(Array.from({ length: 12 }, () => ({})));
    const all = await help.search();
    help.search.mockResolvedValueOnce([all[0], all[0], ...all.slice(1)]);
    expect(rows(await lookupOf(help).search('guide')).map((r) => r.heading)).toEqual(all.slice(0, 10).map((h) => h.heading));
  });

  it('names nothing with an ID of another run, a guessed ID, a reference or an address', async () => {
    const help = ten();
    const before = rows(await lookupOf(help).search('guide'));
    const { search, read } = lookupOf(help);
    // The next search's IDs can't be written before it has answered: the letters are each section's own.
    const now = rows(await search('guide'));
    expect(new Set(now.map((r) => r.section.split('-')[1])).size).toBeGreaterThan(1);
    const letters = now[0].section.split('-')[1];
    const guesses = [before[9].section, `10-${letters}`, '10', 'guide.page#part-10', 'https://example.com/help'];
    for (const section of guesses) {
      const out = await read({ section });
      expect(failure(out)).toMatchObject({ code: 'INVALID_ARGUMENT', recoverable: true });
      expect(sourceOf(out)).toBeUndefined();
    }
    expect(help.read).not.toHaveBeenCalled();
  });

  it('answers the same search and the same read again alike, searching once', async () => {
    const help = ten();
    const { search, read } = lookupOf(help);
    const first = await search('Import  posts');
    expect(await search('import posts')).toEqual(first);
    expect(help.search).toHaveBeenCalledTimes(1);
    // Asked twice at once, in two spellings, it is still one search.
    const [a, b] = await Promise.all([search('Two  words'), search('two words')]);
    expect(b).toEqual(a);
    expect(help.search).toHaveBeenCalledTimes(2);
    const id = rows(first)[2].section;
    const once = await read({ section: id });
    const again = await read({ section: id });
    expect(again).toEqual(once);
    expect(citeHelp(citeHelp([], once), again)).toEqual([{ ref: 'guide.page#part-3' }]);
  });

  it('stops searching after the run’s share, and still reads what was offered', async () => {
    const help = ten();
    const { search, read } = lookupOf(help);
    // One that fails takes none of the share.
    help.search.mockRejectedValueOnce(new HelpServiceError('queue-full', 'Full.'));
    expect(await search('failed')).toMatchObject({ ok: false });
    help.search.mockClear();
    const first = await search('words 1');
    for (let i = 2; i <= HELP_RUN_SEARCHES; i++) expect(await search(`words ${i}`)).toMatchObject({ ok: true });
    expect(failure(await search('one more'))).toMatchObject({ code: 'BUSY', recoverable: false });
    expect(help.search).toHaveBeenCalledTimes(HELP_RUN_SEARCHES);
    expect(await search('words 1')).toEqual(first);
    expect(await read({ section: rows(first)[0].section })).toMatchObject({ ok: true });
  });

  it('says when nothing matches, and where else to look', async () => {
    const none = { ...ten(), search: async () => [] };
    const welcome = await lookupOf(none).search('book a flight');
    expect(welcome).toMatchObject({ ok: true, content: { sections: [], note: expect.stringContaining('Say that Help doesn’t cover it') } });
    const editor = await lookupOf(none, { topics: TOPICS }).search('book a flight');
    expect(editor.content).toMatchObject({ note: expect.stringContaining('what you know of this project') });
    expect(sourceOf(welcome)).toBeUndefined();
  });

  it('refuses a section Help no longer has, or answers with another one', async () => {
    const help = ten();
    const { search, read } = lookupOf(help);
    const [first, second] = rows(await search('guide'));
    const other = await help.read('guide.page#part-2');
    help.read.mockResolvedValueOnce({ status: 'unavailable', ref: 'guide.page#part-1', reason: 'unknown' });
    const gone = await read({ section: first.section });
    help.read.mockResolvedValueOnce(other);
    const moved = await read({ section: first.section });
    for (const out of [gone, moved]) {
      expect(failure(out)).toMatchObject({ code: 'INVALID_ARGUMENT', recoverable: true });
      expect(sourceOf(out)).toBeUndefined();
    }
    expect(await read({ section: second.section })).toMatchObject({ ok: true });
  });

  it('says why Help gave nothing, in words of its own', async () => {
    const help = ten();
    const { search, read } = lookupOf(help);
    const section = rows(await search('guide'))[0].section;
    const errors = [
      [new HelpServiceError('unavailable', 'ENOENT /secret/content.json'), 'VALIDATION_FAILED', false],
      [new HelpServiceError('stopped', 'Help has stopped.'), 'VALIDATION_FAILED', false],
      [new HelpServiceError('queue-full', 'Full.'), 'BUSY', true],
      ['no error at all', 'VALIDATION_FAILED', false]
    ] as const;
    for (const [error, code, recoverable] of errors) {
      help.search.mockRejectedValueOnce(error);
      help.read.mockRejectedValueOnce(error);
      for (const out of [await search('something else'), await read({ section })]) {
        expect(failure(out)).toMatchObject({ code, recoverable });
        expect(failure(out).message).not.toContain('secret');
        expect(sourceOf(out)).toBeUndefined();
      }
    }
    // A failed search is none of the run's: it is asked for again.
    expect(await search('something else')).toMatchObject({ ok: true });
  });

  it('answers a stopped run at once, and takes nothing from an answer that comes late', async () => {
    for (const late of ['resolve', 'reject'] as const) {
      const ctl = new AbortController();
      const help = ten();
      const { search, read } = lookupOf(help, { signal: ctl.signal });
      const section = rows(await search('guide'))[0].section;
      const answer = await help.read('guide.page#part-1');
      const settle: (() => void)[] = [];
      const pending = <T>(value: T) =>
        new Promise<T>((resolve, reject) => settle.push(() => (late === 'resolve' ? resolve(value) : reject(new Error('late')))));
      help.search.mockImplementationOnce(() => pending([]));
      help.read.mockImplementationOnce(() => pending(answer));
      const waiting = [search('another'), read({ section })];
      await vi.waitFor(() => expect(settle).toHaveLength(2));
      ctl.abort();
      for (const out of await Promise.all(waiting)) {
        expect(failure(out)).toMatchObject({ code: 'CANCELLED', recoverable: false });
        expect(sourceOf(out)).toBeUndefined();
      }
      settle.forEach((s) => s());
      await new Promise((r) => setTimeout(r, 0));
      const calls = help.search.mock.calls.length;
      expect(failure(await search('after'))).toMatchObject({ code: 'CANCELLED' });
      expect(help.search).toHaveBeenCalledTimes(calls);
    }
  });

  it('takes a stop that comes as Help answers', async () => {
    const ctl = new AbortController();
    const help = ten();
    const { search, read } = lookupOf(help, { signal: ctl.signal });
    const section = rows(await search('guide'))[0].section;
    const answer = await help.read('guide.page#part-1');
    let settle!: (r: HelpReadResult) => void;
    const reading = new Promise<HelpReadResult>((resolve) => (settle = resolve));
    help.read.mockReturnValueOnce(reading);
    const out = read({ section });
    // Heard after the lookup has taken the answer, and before it has gone on with it.
    void reading.then(() => ctl.abort());
    settle(answer);
    expect(failure(await out)).toMatchObject({ code: 'CANCELLED' });
    expect(sourceOf(await out)).toBeUndefined();
  });
});

describe('the sources an answer cites', () => {
  const ok = (ref: string): ToolOutcome => ({ ok: true, content: {}, helpSource: { ref } });

  it('are the last three different sections read', () => {
    const read = ['a.b', 'a.b#c', 'a.b', 'a.b#d', 'a.b#e'].map(ok);
    expect(read.reduce<HelpSource[]>(citeHelp, [])).toEqual([{ ref: 'a.b' }, { ref: 'a.b#d' }, { ref: 'a.b#e' }]);
  });

  it('go beside the result a model is sent, never in it', async () => {
    const { search, read } = lookupOf(ten());
    const out = stamp(await read({ section: rows(await search('guide'))[9].section }), 7);
    expect(out.helpSource).toEqual({ ref: 'guide.page#part-10' });
    expect(serializeResult(out.content, READ_HELP)).not.toContain('guide.page');
  });

  it('never come from a search, a topic or a failure', async () => {
    const { search, read } = lookupOf(ten(), { topics: TOPICS });
    const outcomes = [await search('guide'), await read({ topic: 'blog' }), await read({ section: 'made-up' })];
    expect(outcomes.reduce<HelpSource[]>(citeHelp, [])).toEqual([]);
  });

  it('never advertises a citation longer than Studio Help can open', () => {
    const article = 'help#';
    const longest = article + 'a'.repeat(HELP_SOURCE_REF_MAX - article.length);
    expect(HELP_SOURCE_REF_MAX).toBe(HELP_REF_MAX);
    expect(parseHelpRef(longest)).not.toBeNull();
    expect(helpSource(longest)).toEqual({ ref: longest });
    expect(helpSource(longest + 'b')).toBeNull();
    expect(helpSource('a'.repeat(256))).toBeNull();
  });

  it('are references, and short enough to keep', () => {
    expect(helpSource(EXISTING)).toEqual({ ref: EXISTING });
    expect(helpSource('a'.repeat(HELP_SOURCE_REF_MAX))).not.toBeNull();
    for (const bad of ['', 'https://example.com', `help:${EXISTING}`, 'a'.repeat(HELP_SOURCE_REF_MAX + 1)])
      expect(helpSource(bad)).toBeNull();
  });

  it('are read back from a stored answer as references alone, each once and no more than an answer cites (#5815)', () => {
    expect(storedHelpSources([{ ref: EXISTING }])).toEqual([{ ref: EXISTING }]);
    // Fresh objects, with nothing else a file put beside the reference.
    const stored = { ref: EXISTING, label: 'Open anything', href: 'https://example.com' };
    const kept = storedHelpSources([stored]);
    expect(kept).toEqual([{ ref: EXISTING }]);
    expect(Object.keys(kept[0])).toEqual(['ref']);
    expect(kept[0]).not.toBe(stored);
    expect(stored).toEqual({ ref: EXISTING, label: 'Open anything', href: 'https://example.com' });
    for (const raw of [undefined, null, 'importing.wordpress', { ref: EXISTING }, 7, [null, 1, 'x', [], [{ ref: EXISTING }]]])
      expect(storedHelpSources(raw)).toEqual([]);
    const forged = ['', 'javascript:alert(1)', `help:${EXISTING}`, 'https://example.com', 'Importing.WordPress', 'a#b#c', 'a'.repeat(201)];
    expect(storedHelpSources(forged.map((ref) => ({ ref })))).toEqual([]);
    expect(storedHelpSources([{ ref: EXISTING }, { ref: EXISTING }, { ref: 'importing.wordpress' }])).toEqual([
      { ref: EXISTING },
      { ref: 'importing.wordpress' }
    ]);
    const many = Array.from({ length: 50 }, (_, i) => ({ ref: `guide.page#part-${i}` }));
    expect(storedHelpSources(many)).toEqual(many.slice(0, HELP_SOURCES_MAX));
    // Only so many entries are looked at: a long list of junk hides nothing after it.
    const junk = Array.from({ length: HELP_SOURCES_MAX * 4 - 1 }, () => ({ ref: 'Not A Ref' }));
    expect(storedHelpSources([...junk, { ref: EXISTING }, { ref: 'importing.wordpress' }])).toEqual([{ ref: EXISTING }]);
  });
});

describe('the Help tools’ arguments', () => {
  it('are small closed objects that name no article', () => {
    const tools = [...helpToolDefinitions(), ...helpToolDefinitions(TOPICS)];
    for (const t of tools) {
      expect(t.parameters).toMatchObject({ type: 'object', additionalProperties: false });
      expect(t.parameters).not.toHaveProperty('anyOf');
      expect(JSON.stringify(t)).not.toContain('importing.wordpress');
    }
    expect(helpCost(JSON.stringify(helpToolDefinitions()))).toBeLessThan(500);
    expect(Object.keys(helpToolDefinitions()[1].parameters.properties as object)).toEqual(['section', 'part']);
    expect((helpToolDefinitions(TOPICS)[1].parameters.properties as { topic: unknown }).topic).toMatchObject({ enum: [...BUILDER_TOPICS] });
  });

  it('are refused when malformed, before Help is asked', async () => {
    const help = ten();
    const editor = lookupOf(help, { topics: TOPICS });
    const welcome = lookupOf(help);
    const section = rows(await editor.search('guide'))[0].section;
    const bad = [
      await editor.read({}),
      await editor.read({ section, topic: 'blog' }),
      await editor.read({ topic: 'blog', part: 2 }),
      await editor.read({ topic: 'nonsense' }),
      await editor.read({ section, url: 'https://example.com' }),
      await editor.read({ section, url: null }),
      await editor.read({ section, part: 0 }),
      await editor.read({ section: ['x'] }),
      await editor.lookup.run(READ_HELP, '{'),
      await editor.lookup.run('apply_operations', '{}'),
      await welcome.read({ topic: 'blog' }),
      await welcome.read({ section, topic: null }),
      await welcome.lookup.run(SEARCH_HELP, '{"query":"a","section":null}'),
      await welcome.read({}),
      await welcome.search('   '),
      await welcome.search('x'.repeat(500)),
      await welcome.lookup.run(SEARCH_HELP, '{"query":"a","limit":50}')
    ];
    for (const out of bad) expect(failure(out)).toMatchObject({ code: 'INVALID_ARGUMENT', recoverable: true });
    expect(help.search).toHaveBeenCalledTimes(1);
    expect(help.read).not.toHaveBeenCalled();
    expect(failure(await editor.read({ section, part: 2 }))).toMatchObject({ code: 'INVALID_ARGUMENT', recoverable: true });
    // An optional field sent empty is one left out.
    expect(await editor.read({ section, topic: null, part: null })).toMatchObject({ ok: true });
    expect(await editor.read({ section: '', topic: 'blog' })).toMatchObject({ ok: true });
  });

  it.each([false, true])('distinguishes a scoped draft assignment from a live editing role (short = %s)', (short) => {
    const answer = builderHelp(state, 'sharing', short);
    expect(answer).toMatch(/replace.+existing.+asset library/);
    expect(answer).toContain('empty slots');
    expect(answer).toContain('Contributor links…');
    expect(answer).toContain('What they can write');
    expect(answer).toMatch(/drafts for review/);
    expect(answer).toMatch(/cannot restrict a page assignment to one section or field/i);
    expect(answer).toMatch(/live roles apply to the whole project/i);
    expect(answer).toMatch(/only the host can edit published entries/i);
  });

  it('keep every project topic, answered from the project as it is then, whatever Help finds', async () => {
    let now = state;
    const { search, read } = lookupOf({ ...ten(), search: async () => [] }, { topics: builderHelpTopics(() => now) });
    expect(rows(await search('blog'))).toEqual([]);
    for (const topic of BUILDER_TOPICS)
      expect(await read({ topic })).toEqual({ ok: true, content: { topic, answer: builderHelp(state, topic) } });
    // Without its header notice, the project has nothing to say of one.
    expect(builderHelp(state, 'header_notice')).toContain('End date');
    now = structuredClone(state);
    now.site.shell.header.rootIds = [];
    expect(await read({ topic: 'header_notice' })).toEqual({
      ok: true,
      content: { topic: 'header_notice', answer: builderHelp(now, 'header_notice') }
    });
    expect(builderHelp(now, 'header_notice')).not.toContain('End date');
  });

  it('hold a constrained model to the same calls', async () => {
    const { search, lookup } = lookupOf(ten(), { topics: TOPICS });
    for (const compact of [false, true]) {
      const valid = new Ajv2020({ strict: false }).compile(envelopeSchema(helpToolDefinitions(TOPICS), { compact }));
      const reply = (tool: string, args: unknown) => ({ brief_status: 'Reading', action: { tool, args } });
      const section = rows(await search('guide'))[9].section;
      for (const args of [{ section }, { section, part: 1 }, { topic: 'blog' }]) {
        const sent = reply(READ_HELP, args);
        expect(valid(sent)).toBe(true);
        const parsed = parseEnvelope(JSON.stringify(sent));
        if (!parsed.ok) throw new Error(parsed.problem);
        expect(await lookup.run(parsed.tool, parsed.args)).toMatchObject({ ok: true });
      }
      for (const args of [{ section, url: 'x' }, { topic: 'nonsense' }, { section, part: 'two' }])
        expect(valid(reply(READ_HELP, args))).toBe(false);
      for (const args of [{}, { query: 'x'.repeat(121) }, { query: 'a', limit: 50 }]) expect(valid(reply(SEARCH_HELP, args))).toBe(false);
      expect(valid(reply(SEARCH_HELP, { query: 'x'.repeat(120) }))).toBe(true);
    }
  });
});

describe('the size of a Help result', () => {
  const LONG: Record<string, string> = {
    Latin: 'Choose the file to import and check it '.repeat(40),
    Chinese: '导入网站并检查内容'.repeat(200),
    Arabic: 'استيراد موقع ووردبريس '.repeat(80),
    emoji: '👩‍👩‍👧‍👦🧑🏽‍🚀'.repeat(200),
    marks: 'a\u0301\u0323\u0308'.repeat(400),
    escapes: '"\\"\u0007\u0000\ud83d '.repeat(300)
  };

  for (const [name, text] of Object.entries(LONG))
    it(`stays bounded, with ten sections to choose from, in ${name}`, async () => {
      const help = library(
        Array.from({ length: 10 }, () => ({ title: text, heading: `${text}!`, excerpt: text, text: `${text}\nThe last step.` }))
      );
      const { search, read } = lookupOf(help);
      const found = await search('guide');
      expect(rows(found)).toHaveLength(10);
      expect(rows(found).every((r) => r.title.length > 0)).toBe(true);
      expect(rows(found).every((r) => r.excerpt)).toBe(true);
      expect(helpCost(wire(found))).toBeLessThanOrEqual(HELP_SEARCH_TOKENS);
      // Counted here too, whatever helpCost makes of it.
      expect(Buffer.byteLength(wire(found))).toBeLessThanOrEqual(HELP_SEARCH_TOKENS * 4);
      expect((JSON.parse(wire(found)) as { sections: Row[] }).sections[9].section).toBe(rows(found)[9].section);

      const section = rows(found)[9].section;
      let part: number | undefined;
      let whole = '';
      for (let reads = 0; reads < 50; reads++) {
        const out = await read({ section, ...(part ? { part } : {}) });
        const content = out.content as { text: string; nextPart?: number };
        expect(helpCost(wire(out))).toBeLessThanOrEqual(HELP_READ_TOKENS);
        expect(Buffer.byteLength(wire(out))).toBeLessThanOrEqual(HELP_READ_TOKENS * 4);
        expect(content.text).not.toMatch(/\p{Cs}/u);
        expect(sourceOf(out)).toEqual({ ref: 'guide.page#part-10' });
        whole += content.text;
        part = content.nextPart;
        if (!part) break;
      }
      // Nothing of the section is lost between its parts.
      const bare = (s: string) => s.replace(/[\p{Cc}\p{Cs}\s]/gu, '');
      expect(bare(whole)).toBe(bare(`${text}The last step.`));
    });

  it('still tells apart ten sections whose long names start alike', async () => {
    const help = library(
      Array.from({ length: 10 }, (_, i) => ({ title: LONG.Chinese, heading: `${LONG.Chinese}${i}`, excerpt: `第${i}步。${LONG.Chinese}` }))
    );
    const found = rows(await lookupOf(help).search('guide'));
    const distinct = (list: Row[]) => new Set(list.map(({ section: _section, ...shown }) => JSON.stringify(shown))).size;
    expect(distinct(found)).toBe(10);
    expect(new Set(found.map((r) => r.section)).size).toBe(10);
    // Headings that part only at their 21st character, over text that starts alike, are cut no shorter than they need be.
    const late = library(
      Array.from({ length: 10 }, (_, i) => ({
        title: LONG.Chinese,
        heading: `${LONG.Chinese.slice(0, 20)}${i}${LONG.Chinese}`,
        excerpt: LONG.Chinese.slice(0, 14)
      }))
    );
    expect(distinct(rows(await lookupOf(late).search('guide')))).toBe(10);
  });

  it('cuts at a word, and between lines where it can', async () => {
    const line = 'Choose the file to import and check it. '.repeat(40).trim();
    const { search, read } = lookupOf(library([{ text: [line, line, line].join('\n') }, { text: 'word '.repeat(2000) }]));
    const [lines, words] = rows(await search('guide'));
    expect((await read({ section: lines.section })).content).toMatchObject({ text: line, parts: 3, nextPart: 2 });
    expect(((await read({ section: words.section })).content as { text: string }).text).toMatch(/^(word )+word$/);
  });

  it('reads the last of very many parts of one long line without holding up the app', async () => {
    const { search, read } = lookupOf(library([{ text: `${'文'.repeat(700_000)}完` }]));
    const { section } = rows(await search('guide'))[0];
    const started = performance.now();
    const { parts } = (await read({ section })).content as { parts: number };
    expect(parts).toBeGreaterThan(1000);
    const last = (await read({ section, part: parts })).content as { text: string; nextPart?: number };
    expect(last.text.endsWith('完')).toBe(true);
    expect(last.nextPart).toBeUndefined();
    // Minutes when each part measures all that is left of the line.
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('fits a small on-device window, whole', async () => {
    const help = library(
      Array.from({ length: 10 }, () => ({ title: LONG.Chinese, heading: `${LONG.Chinese}!`, excerpt: LONG.Chinese, text: LONG.Chinese }))
    );
    const { search, read } = lookupOf(help, { topics: TOPICS });
    const found = await search('guide');
    const section = rows(found)[9].section;
    const items: CanonicalItem[] = [
      { kind: 'user', text: 'How do I import my old site from WordPress?' },
      { kind: 'assistant', text: '', toolCalls: [{ id: 'a', name: SEARCH_HELP, arguments: '{"query":"guide"}' }] },
      { kind: 'tool_result', callId: 'a', name: SEARCH_HELP, content: wire(found) },
      { kind: 'assistant', text: '', toolCalls: [{ id: 'b', name: READ_HELP, arguments: JSON.stringify({ section }) }] },
      { kind: 'tool_result', callId: 'b', name: READ_HELP, content: wire(await read({ section })) }
    ];
    expect(estimateRequestTokens('', helpToolDefinitions(TOPICS), items, true)).toBeLessThan(8192 - MIN_OUTPUT_TOKENS * 4);
  });
});

describe('what a constrained model hears after a Help result', () => {
  const result = (name: string, out: ToolOutcome): CanonicalItem => ({
    kind: 'tool_result',
    callId: 'a',
    name,
    content: wire(out),
    ...(out.ok ? {} : { isError: true })
  });

  it('is to read a section once some are offered, then to answer', async () => {
    const { search, read, lookup } = lookupOf(ten());
    const found = await search('guide');
    const tools = helpToolDefinitions();
    const hint = finishHint(result(SEARCH_HELP, found), tools);
    const example = parseEnvelope(/\{.*\}/.exec(hint)![0].replace('<section>', rows(found)[9].section));
    if (!example.ok) throw new Error(example.problem);
    const tenth = await lookup.run(example.tool, example.args);
    expect(sourceOf(tenth)).toEqual({ ref: 'guide.page#part-10' });
    expect(finishHint(result(READ_HELP, tenth), tools)).toContain('"tool":"finish"');
    // Beside an edit's tools (#5810), a read answers at once only if it answers everything asked.
    expect(finishHint(result(READ_HELP, tenth), tools)).toContain('Answer from these facts now');
    expect(finishHint(result(READ_HELP, tenth), tools, true)).toMatch(/If that answers everything asked.*Otherwise do only what is left/);
    // A last step that offers no tool asks for none.
    expect(finishHint(result(SEARCH_HELP, found), [])).toBe('');
    expect(finishHint(result(SEARCH_HELP, found), tools.slice(0, 1))).toBe('');
    expect(finishHint(result(SEARCH_HELP, await lookupOf({ ...ten(), search: async () => [] }).search('x')), tools)).toBe('');
    expect(finishHint(result(READ_HELP, await read({ section: 'made-up' })), tools)).toBe('');
  });
});
