/**
 * Getting back into a project from Welcome's chat (#6720, src/main/startup-project-tool.ts): find_projects looks through
 * the projects Welcome lists, by name or by what a project is, or lists them newest first. Asked to open one, the answer
 * carries the one project that matches, its folder there, for Welcome to open as its card does; several matches are
 * offered to choose from, and none, or a project whose folder has gone, opens nothing. Every folder comes from the list,
 * never from the model. Every model here is a fake: nothing is sent anywhere.
 */
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it, vi } from 'vitest';
import { envelopeSchema, parseEnvelope } from '@agent/constrained';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import type { StartupChatEvent } from '@shared/startup-chat';
import { designInventory, type DesignInventory } from '@catalogue/design-inventory';
import { getTheme } from '@catalogue/index';
import type { ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { createBundledModel } from '../../src/main/bundled-model';
import { createStartupChat, MAX_MODEL_STEPS } from '../../src/main/startup-chat';
import { FIND_PROJECTS, matchProjects, startupProjectTool, type ListedProject } from '../../src/main/startup-project-tool';

/** Noon on Monday 14 December 2026, local time: "today" for every call here. */
const NOW = new Date(2026, 11, 14, 12).getTime();
const daysBefore = (days: number) => new Date(2026, 11, 14 - days, 9).toISOString();

const TEST_SITE: ListedProject = { dir: '/Users/a/Sites/test-site', name: 'Test site', openedAt: daysBefore(0) };
const BAKERY: ListedProject = {
  dir: '/Users/a/Sites/crumb',
  name: 'Crumb & Co',
  openedAt: daysBefore(6),
  description: 'A neighbourhood bakery with online orders.'
};
const PORTFOLIO: ListedProject = { dir: '/Users/a/Sites/folio', name: 'Portfolio', openedAt: daysBefore(9), pinned: true };
const GONE: ListedProject = { dir: '/Volumes/Old/archive', name: 'Archive', openedAt: daysBefore(30), missing: true };
const LISTED = [TEST_SITE, BAKERY, PORTFOLIO, GONE];
const SEARCH_DESIGNS = 'search_designs';
/** No theme catalogue: the designs on offer are an installed theme's kits. */
const NO_CATALOGUE = {
  state: 'unavailable',
  reason: 'There is no theme catalog.',
  index: null,
  themes: [],
  revoked: [],
  featured: [],
  canCheck: true
} as unknown as ThemeCatalogueView;

type Result = Record<string, unknown>;
type Call = [name: string, args: unknown];
/** One reply of a scripted model: words, or the words or call it makes from the last result it was sent. */
type Turn = string | Call | ((last: Result) => string);

const PROFILES: Record<string, Partial<ModelCapabilities>> = {
  native: {},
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
      const reply = typeof turn === 'function' ? turn(last.kind === 'tool_result' ? (JSON.parse(last.content) as Result) : {}) : turn;
      if (typeof reply === 'string') {
        if (!constrained) yield { type: 'text', delta: reply };
        yield { type: 'done', stopReason: 'end', text: reply, toolCalls: [] };
        return;
      }
      const [name, args] = reply;
      let call = { id: `call-${++ids}`, name, arguments: JSON.stringify(args) };
      if (constrained) {
        const envelope = { brief_status: 'Working', action: { tool: name, args } };
        expect(new Ajv2020({ strict: false }).validate(envelopeSchema(req.tools), envelope)).toBe(true);
        const parsed = parseEnvelope(JSON.stringify(envelope));
        if (!parsed.ok) throw new Error(parsed.problem);
        call = { ...call, name: parsed.tool, arguments: parsed.args };
      }
      yield { type: 'tool_call', call };
      yield { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [call] };
    }
  };
  return { adapter, requests };
}

/** Welcome's conversation, with `listed` as its recent projects, and `designs` on offer if any. */
function welcome(
  turns: Turn[],
  listed: readonly ListedProject[] = LISTED,
  caps: Partial<ModelCapabilities> = {},
  designs?: DesignInventory
) {
  const { adapter, requests } = scripted(turns, caps);
  const events: StartupChatEvent[] = [];
  const projects = vi.fn(async () => structuredClone(listed));
  const chat = createStartupChat({
    bundled: createBundledModel(),
    aiOn: () => true,
    projectOpen: () => false,
    routing: async () => 'fixed',
    defaultRecipient: async () => ({ provider: 'openai', model: 'gpt-6.2-sol' }),
    routes: async () => ({ local: null, hosted: { provider: 'siteorigin', model: 'x' }, frontier: null }),
    offline: () => false,
    open: async (want) => ({ adapter, model: 'gpt-6.2-sol', provider: want.provider }),
    inventory: async () => {
      if (designs) return designs;
      throw new Error('No designs are needed.');
    },
    emit: (e) => events.push(structuredClone(e)),
    tools: [startupProjectTool({ projects, now: () => NOW })]
  });
  /** Ask, and the answer's event. */
  const ask = async (text: string) => {
    const sent = await chat.send({ text });
    if (!sent.ok) throw new Error(sent.error.message);
    const last = await vi.waitFor(() => {
      const e = events.find((x) => 'runId' in x && x.runId === sent.runId && ['answer', 'failed', 'stopped'].includes(x.type));
      if (!e) throw new Error('It has not ended.');
      return e;
    });
    if (last.type !== 'answer') throw new Error(`It ended as ${JSON.stringify(last)}`);
    return last;
  };
  return { chat, events, requests, projects, ask };
}

/** The result the model was sent for its last call. */
const lastResult = (req: CanonicalModelRequest) => {
  const item = req.items.at(-1);
  if (item?.kind !== 'tool_result') throw new Error('The request ends with no tool result.');
  return JSON.parse(item.content) as Result;
};

describe('asking Welcome’s chat to open a project', () => {
  for (const [profile, caps] of Object.entries(PROFILES)) {
    it(`opens the one project the name finds, with ${profile} calls`, async () => {
      const w = welcome(
        [[FIND_PROJECTS, { query: 'the test site project', open: true }], (r) => `Opening ${String(r.note)}`],
        LISTED,
        caps
      );
      const answer = await w.ask('Please open the test site project');
      expect(answer.open).toEqual({ dir: TEST_SITE.dir, name: 'Test site' });
      expect(answer.message.projects).toEqual([{ dir: TEST_SITE.dir, name: 'Test site' }]);
      // Offered by the tools and named in the prompt, and its result tells the model what happens.
      expect(w.requests[0].tools.map((t) => t.name)).toContain(FIND_PROJECTS);
      expect(w.requests[0].system).toContain(FIND_PROJECTS);
      const result = lastResult(w.requests[1]);
      expect(result).toMatchObject({ matched: 1, projects: [{ name: 'Test site', lastOpened: '2026-12-14', daysAgo: 0 }] });
      expect(result.note).toMatch(/"Test site" opens for the author once you answer/);
      // No folder reaches the model: it can only name a project, never point at a place on the disk.
      expect(JSON.stringify(result)).not.toContain('/Users/');
      // The answer the conversation keeps carries no request to open: read back, it opens nothing again.
      expect(w.chat.state().messages.at(-1)).toEqual(answer.message);
      expect(JSON.stringify(w.chat.state())).not.toContain('"open"');
    });
  }

  it('finds a project by what it is, as "the bakery one"', async () => {
    const w = welcome([[FIND_PROJECTS, { query: 'bakery one', open: true }], 'Opening Crumb & Co.']);
    const answer = await w.ask('Open the bakery one');
    expect(answer.open).toEqual({ dir: BAKERY.dir, name: 'Crumb & Co' });
  });

  it('offers the projects to choose from when the name matches more than one, and opens none', async () => {
    const other: ListedProject = { dir: '/Users/a/Sites/test-site-2', name: 'Test site two', openedAt: daysBefore(2) };
    const w = welcome([[FIND_PROJECTS, { query: 'test', open: true }], 'Which one?'], [TEST_SITE, other, BAKERY]);
    const answer = await w.ask('Open the test project');
    expect(answer.open).toBeUndefined();
    expect(answer.message.projects).toEqual([
      { dir: TEST_SITE.dir, name: 'Test site' },
      { dir: other.dir, name: 'Test site two' }
    ]);
    expect(lastResult(w.requests[1]).note).toMatch(/Several projects match/);
  });

  it('replays ordered project cards for a follow-up without sending local folders', async () => {
    const other: ListedProject = { dir: '/Users/a/Sites/two', name: 'Test site two', openedAt: daysBefore(2) };
    const w = welcome(
      [
        [FIND_PROJECTS, { query: 'test', open: true }],
        'Which one?',
        [FIND_PROJECTS, { query: 'Test site two', open: true }],
        'Opening it.'
      ],
      [TEST_SITE, other, BAKERY]
    );
    await w.ask('Open test');
    expect((await w.ask('The second one')).open?.dir).toEqual(other.dir);
    expect(JSON.stringify(w.requests[2].items)).toContain('Test site two');
    expect(JSON.stringify(w.requests)).not.toContain('/Users/');
    expect(lastResult(w.requests[3])).toMatchObject({ opening: other.name, matched: 1 });
  });
  it('opens nothing, and offers nothing, when no project has the name', async () => {
    const w = welcome([[FIND_PROJECTS, { query: 'garden centre', open: true }], 'No project matches.']);
    const answer = await w.ask('Open the garden centre site');
    expect(answer.open).toBeUndefined();
    expect(answer.message.projects).toEqual([]);
    const result = lastResult(w.requests[1]);
    expect(result).toMatchObject({ matched: 0, projects: [] });
    expect(result.note).toMatch(/No project on the list matches: say so, and name no project/);
  });

  it('says a project whose folder has gone is missing rather than opening it', async () => {
    const w = welcome([[FIND_PROJECTS, { query: 'archive', open: true }], 'Its folder is missing.']);
    const answer = await w.ask('Open my archive');
    expect(answer.open).toBeUndefined();
    expect(answer.message.projects).toEqual([{ dir: GONE.dir, name: 'Archive', missing: true }]);
    const result = lastResult(w.requests[1]);
    expect(result).toMatchObject({ projects: [{ name: 'Archive', folderMissing: true }] });
    expect(result.note).toMatch(/folder is missing/);
  });

  it('offers, without opening, the one match while another project’s description couldn’t be read in time', async () => {
    const slow: ListedProject = { dir: '/Volumes/Share/loaf', name: 'Loaf', openedAt: daysBefore(3), unread: true };
    const w = welcome([[FIND_PROJECTS, { query: 'bakery', open: true }], 'Is it this one?'], [...LISTED, slow]);
    const answer = await w.ask('Open the bakery one');
    expect(answer.open).toBeUndefined();
    expect(answer.message.projects).toEqual([{ dir: BAKERY.dir, name: 'Crumb & Co' }]);
    expect(lastResult(w.requests[1]).note).toMatch(/couldn’t be read in time/);
    // The project it couldn't read opens all the same when its own name is asked for.
    const named = welcome([[FIND_PROJECTS, { query: 'loaf', open: true }], 'Opening Loaf.'], [...LISTED, slow]);
    expect((await named.ask('Open Loaf')).open).toEqual({ dir: slow.dir, name: 'Loaf' });
  });

  it('opens nothing for a project found without being asked to open it', async () => {
    for (const args of [{ query: 'test site' }, { query: 'test site', open: false }]) {
      const w = welcome([[FIND_PROJECTS, args], 'You have Test site.']);
      const answer = await w.ask('Do I still have the test site?');
      expect(answer.open).toBeUndefined();
      expect(answer.message.projects).toEqual([{ dir: TEST_SITE.dir, name: 'Test site' }]);
    }
  });

  it('opens nothing found earlier once a later look through the projects lists them or fails', async () => {
    for (const later of [{}, { query: 7 }]) {
      const w = welcome([[FIND_PROJECTS, { query: 'test site', open: true }], [FIND_PROJECTS, later], 'I’m not sure which you meant.']);
      const answer = await w.ask('Open the test site, or is there another?');
      expect(answer.open).toBeUndefined();
      // What the lookup found is still offered, to open with a click.
      expect(answer.message.projects).toEqual([{ dir: TEST_SITE.dir, name: 'Test site' }]);
    }
  });

  it('opens what a later lookup found, not an earlier one', async () => {
    const w = welcome([
      [FIND_PROJECTS, { query: 'test site', open: true }],
      [FIND_PROJECTS, { query: 'portfolio', open: true }],
      'Opening Portfolio.'
    ]);
    const answer = await w.ask('Open the test site, no, the portfolio');
    expect(answer.open).toEqual({ dir: PORTFOLIO.dir, name: 'Portfolio' });
  });

  it('opens nothing when the answer runs out of steps with designs it recommended', async () => {
    const inventory = designInventory(NO_CATALOGUE, [getTheme('foundation')]);
    const design = { themeId: 'foundation', kitId: 'business', rationale: 'A clear business site.' };
    const searching: Turn = [SEARCH_DESIGNS, { query: 'bakery' }];
    const w = welcome(
      [
        [FIND_PROJECTS, { query: 'test site', open: true }],
        ['recommend_designs', { designs: [design], fewer: 'No more fit.' }],
        ...Array.from({ length: MAX_MODEL_STEPS - 2 }, () => searching)
      ],
      LISTED,
      {},
      inventory
    );
    const answer = await w.ask('Open the test site if it sells bread, or suggest a design');
    expect(w.requests).toHaveLength(MAX_MODEL_STEPS);
    expect(answer.message.recommendations).toHaveLength(1);
    expect(answer.open).toBeUndefined();
  });
});

describe('asking which projects there are', () => {
  it('never turns a malformed query into a full list, and accepts a corrected call', async () => {
    for (const args of [{ query: '' }, { query: '  ' }, { qurey: 'site' }, { open: true, folder: '/test' }]) {
      const w = welcome([[FIND_PROJECTS, args], [FIND_PROJECTS, {}], 'Test response']);
      const answer = await w.ask('Test fixture');
      expect(answer.open).toBeUndefined();
      expect(w.projects).toHaveBeenCalledTimes(1);
      expect(lastResult(w.requests[1])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
      expect(lastResult(w.requests[1])).not.toHaveProperty('projects');
      expect(lastResult(w.requests[2])).toMatchObject({ ok: true, total: LISTED.length, order: 'newest first' });
      expect(w.requests[0].tools.find((t) => t.name === FIND_PROJECTS)?.parameters).toMatchObject({ additionalProperties: false });
    }
  });
  it('uses global recency for matches with identical dates and never leaks the other names', async () => {
    const old = { ...BAKERY, openedAt: new Date(NOW - 3600_000).toISOString() };
    const newest = { ...TEST_SITE, openedAt: new Date(NOW - 60_000).toISOString() };
    const w = welcome([[FIND_PROJECTS, { query: 'bakery' }], 'Test response'], [old, newest]);
    await w.ask('Test fixture');
    const row = lastResult(w.requests[1]);
    expect(row).toMatchObject({ matched: 1, projects: [{ name: old.name, recency: 2, daysAgo: 0 }] });
    expect(JSON.stringify(row)).not.toContain(newest.name);
  });
  it('lists every project newest first, with when each was last opened, and offers no cards Welcome already shows', async () => {
    // Listed out of order, as pins and settings may leave them.
    const w = welcome([[FIND_PROJECTS, { open: true }], 'Last week you worked on Crumb & Co.'], [PORTFOLIO, GONE, TEST_SITE, BAKERY]);
    const answer = await w.ask('What was I working on last week?');
    expect(answer.open).toBeUndefined();
    expect(answer.message.projects).toBeUndefined();
    const result = lastResult(w.requests[1]);
    expect(result).toMatchObject({ today: '2026-12-14', weekday: 'Monday', total: 4, order: 'newest first' });
    expect(result.note).toContain('Nothing opens from a list');
    expect(result.matched).toBeUndefined();
    // A list goes by dates: no descriptions, to keep it short.
    expect(result.projects).toEqual([
      { name: 'Test site', lastOpened: '2026-12-14', daysAgo: 0 },
      { name: 'Crumb & Co', lastOpened: '2026-12-08', daysAgo: 6 },
      { name: 'Portfolio', lastOpened: '2026-12-05', daysAgo: 9, pinned: true },
      { name: 'Archive', lastOpened: '2026-11-14', daysAgo: 30, folderMissing: true }
    ]);
  });

  it('lists every project of a full recent list, and names at most a dozen a lookup finds, counting the rest', async () => {
    const many = Array.from({ length: 38 }, (_, i) => ({
      dir: `/p/${i}`,
      name: `Site ${i}`,
      openedAt: daysBefore(i),
      description: 'Words.'
    }));
    const listed = welcome([[FIND_PROJECTS, {}], 'Many.'], many);
    await listed.ask('Which projects do I have?');
    const all = lastResult(listed.requests[1]);
    expect(all.projects).toHaveLength(38);
    expect(all.more).toBeUndefined();
    const found = welcome([[FIND_PROJECTS, { query: 'site' }], 'Many.'], many);
    await found.ask('Which of my sites are there?');
    const some = lastResult(found.requests[1]);
    expect(some.projects).toHaveLength(12);
    expect(some.more).toBe(26);
    expect(some.projects).toContainEqual(expect.objectContaining({ name: 'Site 0', description: 'Words.' }));
  });

  it('says when Welcome lists no projects', async () => {
    const w = welcome([[FIND_PROJECTS, {}], 'None yet.'], []);
    await w.ask('What was I working on?');
    expect(lastResult(w.requests[1])).toMatchObject({ total: 0, projects: [], note: 'Welcome lists no projects yet.' });
  });

  it('refuses arguments it can’t read, opening nothing', async () => {
    const w = welcome([[FIND_PROJECTS, { query: 7 }], 'Sorry.']);
    const answer = await w.ask('Open 7');
    expect(answer.open).toBeUndefined();
    const item = w.requests[1].items.at(-1);
    expect(item).toMatchObject({ kind: 'tool_result', isError: true });
    const tool = startupProjectTool({ projects: async () => LISTED });
    const signal = new AbortController().signal;
    const inventory = async () => designInventory(NO_CATALOGUE, []);
    expect(await tool.run('{not json', { signal, inventory })).toMatchObject({ ok: false });
  });
});

describe('matching a project by name', () => {
  it('takes the project whose whole name was given over others that start the same', () => {
    const copy: ListedProject = { dir: '/b', name: 'Test site copy', openedAt: daysBefore(1) };
    expect(matchProjects([copy, TEST_SITE], 'Test Site').map((p) => p.dir)).toEqual([TEST_SITE.dir]);
    // Filler in the request is left out, and an article the name starts with.
    const the: ListedProject = { dir: '/t', name: 'The Harbour', openedAt: daysBefore(1) };
    const more: ListedProject = { dir: '/h', name: 'Harbour walks', openedAt: daysBefore(1) };
    expect(matchProjects([more, the], 'please open my harbour project').map((p) => p.dir)).toEqual(['/t']);
    // A name with a filler word in it is given whole by it, and never stands for a shorter one.
    const shop: ListedProject = { dir: '/s', name: 'Shop', openedAt: daysBefore(1) };
    const shopOne: ListedProject = { dir: '/s1', name: 'Shop One', openedAt: daysBefore(2) };
    expect(matchProjects([shop, shopOne], 'Shop One').map((p) => p.dir)).toEqual(['/s1']);
    expect(matchProjects([shopOne, shop], 'the shop').map((p) => p.dir)).toEqual(['/s']);
    expect(matchProjects([shopOne, the], 'an harbour').map((p) => p.dir)).toEqual(['/t']);
    // A name made of request words is given whole by them, before they are taken for the asking.
    const one: ListedProject = { dir: '/o', name: 'One', openedAt: daysBefore(1) };
    const projectOne: ListedProject = { dir: '/po', name: 'Project One', openedAt: daysBefore(2) };
    expect(matchProjects([one, projectOne], 'Project One').map((p) => p.dir)).toEqual(['/po']);
    const project: ListedProject = { dir: '/p', name: 'Project', openedAt: daysBefore(1) };
    const a: ListedProject = { dir: '/a', name: 'A', openedAt: daysBefore(1) };
    expect(matchProjects([a, project], 'the project').map((p) => p.dir)).toEqual(['/p']);
    expect(matchProjects([a, project], 'open the project').map((p) => p.dir)).toEqual(['/p']);
    // A name made of filler is given whole only as it stands: "A" is never every name, nor "Project A" "Project".
    const projectA: ListedProject = { dir: '/pa', name: 'Project A', openedAt: daysBefore(1) };
    expect(matchProjects([project, projectA], 'Project A').map((p) => p.dir)).toEqual(['/pa']);
    expect(matchProjects([project], 'Project A')).toEqual([]);
    // Asked for by the words around a name, the name they give wins over a longer one with the same words.
    const atlas: ListedProject = { dir: '/at', name: 'Atlas', openedAt: daysBefore(1) };
    const projectAtlas: ListedProject = { dir: '/pat', name: 'Project Atlas', openedAt: daysBefore(1) };
    expect(matchProjects([projectAtlas, atlas], 'open the project called Atlas').map((p) => p.dir)).toEqual(['/at']);
    expect(matchProjects([projectAtlas, atlas], 'the one named Atlas').map((p) => p.dir)).toEqual(['/at']);
    // Asked to open a name, the name is what is matched whole: never a shorter one with its key words, nor one that only
    // has the asking in it.
    expect(matchProjects([atlas, projectAtlas], 'open Project Atlas').map((p) => p.dir)).toEqual(['/pat']);
    expect(matchProjects([shop, shopOne], 'please open Shop One').map((p) => p.dir)).toEqual(['/s1']);
    const shopCopy: ListedProject = { dir: '/s1c', name: 'Shop One Copy', openedAt: daysBefore(2) };
    expect(matchProjects([shopCopy, shopOne], 'open Shop One').map((p) => p.dir)).toEqual(['/s1']);
    const access: ListedProject = { dir: '/oa', name: 'Open Access Project', openedAt: daysBefore(1) };
    expect(matchProjects([access, projectA], 'open Project A').map((p) => p.dir)).toEqual(['/pa']);
    // A name that starts with the asking is still given whole by itself.
    const house: ListedProject = { dir: '/oh', name: 'Open House', openedAt: daysBefore(1) };
    const houseBare: ListedProject = { dir: '/ho', name: 'House', openedAt: daysBefore(1) };
    expect(matchProjects([houseBare, house], 'Open House').map((p) => p.dir)).toEqual(['/oh']);
    expect(matchProjects([houseBare, house], 'open Open House').map((p) => p.dir)).toEqual(['/oh']);
    // Given as it stands, a name beats one its wording could leave: "Open House" is not "open House".
    expect(matchProjects([house, houseBare], 'House').map((p) => p.dir)).toEqual(['/ho']);
    // A name in quotes is the one asked for.
    expect(matchProjects([house, houseBare], 'open "House"').map((p) => p.dir)).toEqual(['/ho']);
    expect(matchProjects([houseBare, house], 'reopen “Open House” please').map((p) => p.dir)).toEqual(['/oh']);
    expect(matchProjects([shop, shopOne], 'the project called Shop One').map((p) => p.dir)).toEqual(['/s1']);
    expect(matchProjects([shop, shopOne], 'the project named Shop One').map((p) => p.dir)).toEqual(['/s1']);
    // Words outside the quotes that say which one still count.
    const acme: ListedProject = { dir: '/ap', name: 'Acme Production', openedAt: daysBefore(1) };
    const acmeStaging: ListedProject = { dir: '/as', name: 'Acme Staging', openedAt: daysBefore(1) };
    const beacon: ListedProject = { dir: '/bs', name: 'Beacon Staging', openedAt: daysBefore(1) };
    expect(matchProjects([acme, beacon], '"Acme" staging')).toEqual([]);
    expect(matchProjects([acme, acmeStaging], '"Acme" staging').map((p) => p.dir)).toEqual(['/as']);
    expect(matchProjects([acme, house], 'open "2026"')).toEqual([]);
    expect(matchProjects([acmeStaging, acme], 'staging "Acme"').map((p) => p.dir)).toEqual(['/as']);
    expect(matchProjects([acme, acmeStaging], 'open the "Acme" staging one').map((p) => p.dir)).toEqual(['/as']);
    // A quoted name's words are whole and together, in the name.
    const studio1: ListedProject = { dir: '/s1p', name: 'Studio 1 Production', openedAt: daysBefore(1) };
    const studio10: ListedProject = { dir: '/s10', name: 'Studio 10 Staging', openedAt: daysBefore(1) };
    expect(matchProjects([studio10, studio1], 'open "Studio 1"').map((p) => p.dir)).toEqual(['/s1p']);
    expect(matchProjects([studio10, studio1], '"Studio 1" staging')).toEqual([]);
    const york: ListedProject = { dir: '/ny', name: 'New York Production', openedAt: daysBefore(1) };
    const yorkStaging: ListedProject = {
      dir: '/ys',
      name: 'York Staging',
      openedAt: daysBefore(1),
      description: 'New website for a café in York, England.'
    };
    expect(matchProjects([yorkStaging, york], '"New York" staging')).toEqual([]);
    // Every quoted name counts, and a number is a whole word.
    const store10: ListedProject = { dir: '/st10', name: 'New York Store 10', openedAt: daysBefore(1) };
    const store1: ListedProject = { dir: '/st1', name: 'Store 1', openedAt: daysBefore(1), description: 'Our flagship store in New York.' };
    expect(matchProjects([store10, store1], '"New York" "Store 1"')).toEqual([]);
    expect(matchProjects([store10, store1], '"New York" Store 1')).toEqual([]);
    expect(matchProjects([store10, store1], 'store 1 flagship').map((p) => p.dir)).toEqual(['/st1']);
    expect(matchProjects([store10, store1], 'new york store 10').map((p) => p.dir)).toEqual(['/st10']);
    // A number read whole never leaves one project to open by another number in its description.
    const branch: ListedProject = { dir: '/b10', name: 'Store 10', openedAt: daysBefore(1), description: 'Our branch at 1 Market Street.' };
    const eleven: ListedProject = { dir: '/b11', name: 'Store 11', openedAt: daysBefore(1) };
    expect(matchProjects([eleven, branch], 'Store 1').map((p) => p.dir)).toEqual(['/b10', '/b11']);
    // And a request that is a name, as it stands, is that project alone.
    const one1: ListedProject = { dir: '/b1', name: 'Store 1', openedAt: daysBefore(1) };
    expect(matchProjects([branch, one1], 'Store 1').map((p) => p.dir)).toEqual(['/b1']);
    expect(matchProjects([branch, one1], 'the  store 1').map((p) => p.dir)).toEqual(['/b1']);
    // One only made the same by dropping punctuation keeps the projects its words describe beside it.
    const cCourse: ListedProject = { dir: '/cc', name: 'C Course', openedAt: daysBefore(1) };
    const camp: ListedProject = { dir: '/cp', name: 'Code Camp', openedAt: daysBefore(1), description: 'C++ course for beginners.' };
    expect(matchProjects([camp, cCourse], 'C++ Course').map((p) => p.dir)).toEqual(['/cc', '/cp']);
    // The same letters however they are encoded are letter for letter.
    const cafe: ListedProject = { dir: '/cf', name: 'Cafe\u0301', openedAt: daysBefore(1) };
    const roast: ListedProject = { dir: '/mr', name: 'Morning Roast', openedAt: daysBefore(1), description: 'A neighbourhood café.' };
    expect(matchProjects([roast, cafe], 'Caf\u00e9').map((p) => p.dir)).toEqual(['/cf']);
    // Quoted names are each held whole: neither word run is enough alone.
    const roasters: ListedProject = { dir: '/nyc', name: 'New York Coffee Roasters Shop', openedAt: daysBefore(1) };
    expect(matchProjects([roasters], '"New York" "Coffee Shop"')).toEqual([]);
    // "Called" in a name is part of it, not the asking.
    const place: ListedProject = { dir: '/pl', name: 'A Place Called Home', openedAt: daysBefore(1) };
    const home: ListedProject = { dir: '/hm', name: 'Home', openedAt: daysBefore(1) };
    expect(matchProjects([home, place], 'open A Place Called Home').map((p) => p.dir)).toEqual(['/pl']);
    expect(matchProjects([place, home], 'the project called Home').map((p) => p.dir)).toEqual(['/hm']);
    // "&" is "and", either way round.
    const crumbCopy: ListedProject = { ...BAKERY, dir: '/copy', name: 'Crumb & Co Copy' };
    expect(matchProjects([crumbCopy, BAKERY], 'crumb and co').map((p) => p.dir)).toEqual([BAKERY.dir]);
    const bread: ListedProject = { dir: '/bb', name: 'Bread and Butter', openedAt: daysBefore(1) };
    const breadBare: ListedProject = { dir: '/b2', name: 'Bread Butter', openedAt: daysBefore(1) };
    expect(matchProjects([breadBare, bread], 'bread & butter').map((p) => p.dir)).toEqual(['/bb']);
    expect(matchProjects([breadBare, bread], 'Bread&Butter').map((p) => p.dir)).toEqual(['/bb']);
  });

  it('offers both of two projects with the same name', () => {
    const twin: ListedProject = { ...TEST_SITE, dir: '/elsewhere/test-site' };
    expect(matchProjects([TEST_SITE, twin], 'test site').map((p) => p.dir)).toEqual([TEST_SITE.dir, twin.dir]);
  });

  it('offers a project whose description has the words beside one with that name, never choosing between them', () => {
    const named: ListedProject = { dir: '/demo', name: 'Bakery', openedAt: daysBefore(20) };
    expect(matchProjects([BAKERY, named], 'the bakery one').map((p) => p.dir)).toEqual([named.dir, BAKERY.dir]);
  });

  it('reads accents, case and punctuation as the same word, and a word by its start', () => {
    const cafe: ListedProject = { dir: '/c', name: 'Café Lumière', openedAt: daysBefore(1) };
    expect(matchProjects([cafe], 'cafe lumiere')).toEqual([cafe]);
    expect(matchProjects([cafe], 'CAFÉ')).toEqual([cafe]);
    expect(matchProjects([BAKERY], 'crumb and co')).toEqual([BAKERY]);
    expect(matchProjects([BAKERY], 'crumbs')).toEqual([]);
  });

  it('ranks a match in the name above one only in the description', () => {
    const bakeryNamed: ListedProject = { dir: '/d', name: 'Bakery demo', openedAt: daysBefore(20) };
    expect(matchProjects([BAKERY, bakeryNamed], 'bakery').map((p) => p.dir)).toEqual([bakeryNamed.dir, BAKERY.dir]);
  });

  it('matches nothing for words no project has', () => {
    expect(matchProjects(LISTED, 'garden centre')).toEqual([]);
    expect(matchProjects(LISTED, '  ')).toEqual([]);
    expect(matchProjects(LISTED, '&!?')).toEqual([]);
  });

  it('ties go by the list’s own order', () => {
    const a: ListedProject = { dir: '/a', name: 'Shop one', openedAt: daysBefore(5) };
    const b: ListedProject = { dir: '/b', name: 'Shop two', openedAt: daysBefore(1) };
    expect(matchProjects([a, b], 'shop').map((p) => p.dir)).toEqual(['/a', '/b']);
    expect(matchProjects([b, a], 'shop').map((p) => p.dir)).toEqual(['/b', '/a']);
  });
});
